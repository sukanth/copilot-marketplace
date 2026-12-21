#!/usr/bin/env python3
"""Pull request plumbing for the pr-review skill (Azure DevOps and GitHub). Standard library only.

Subcommands
  fetch     Collect PR metadata, linked work, threads, checks, the diff vs the merge base, and (ADO) change-tracking
            IDs into --out. Git work happens in a scratch clone at --out/repo that borrows objects from a local clone
            when one exists; the user's checkouts are never modified.
  worktree  Add (or --remove) a detached scratch worktree at the PR merge result, head, or merge base.
  anchors   Validate a comments file against the PR diff and the posting rules. Exit 1 on any error.
  post      Publish inline comments and an optional vote. Dry run unless --apply.
  vote      Cast or change only the vote. Dry run unless --apply.
  resolve   Resolve one of your own threads, with an optional short reply. Dry run unless --apply.
  reply     Follow up in an existing thread (an incomplete fix). Dry run unless --apply.
  status    Live check during a review: exit 3 if the PR moved or changed state; reports new threads.
  verify    Read back what `post` published and the current vote. Exit 1 on any mismatch.

Comments file (JSON): {"comments": [{"key": "C1", "path": "src/a.ts", "line": 42, "start_line": 40,
  "side": "right", "severity": "blocking", "body": "markdown"}], "review_body": ""}   (a bare list also works)
Votes: approve | suggestions | wait | reject | reset   (ADO 10/5/-5/-10/0; GitHub APPROVE/COMMENT/REQUEST_CHANGES).
Omit the vote to leave it unchanged. Every write re-checks that the PR is still open at the reviewed head.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ADO_RESOURCE = "499b84ac-1321-427f-aa17-267ca6975798"
MS_TENANT = "72f988bf-86f1-41af-91ab-2d7cd011db47"
ADO_VOTES = {"approve": 10, "suggestions": 5, "reset": 0, "wait": -5, "reject": -10}
GH_EVENTS = {"approve": "APPROVE", "suggestions": "COMMENT", "reset": "COMMENT", "wait": "REQUEST_CHANGES",
             "reject": "REQUEST_CHANGES"}
GENERATED_HINTS = re.compile(
    r"(^|/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|npm-shrinkwrap\.json|Cargo\.lock|go\.sum|poetry\.lock|"
    r"packages\.lock\.json|.*\.min\.(js|css)|.*\.snap)$|(^|/)(\.generated|generated|dist|vendor|node_modules)/", re.I)
SECRET_HINTS = re.compile(
    r"(AccountKey=|SharedAccessSignature=|SharedAccessKey=|InstrumentationKey=[0-9a-f-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY|"
    r"\bgh[pousr]_[A-Za-z0-9]{20,}|\bxox[abp]-|\bAKIA[0-9A-Z]{16}\b|\beyJ[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{20,})")
MODEL_WORDS = re.compile(r"\b(claude|gpt-?\d[\w.-]*|gemini|grok|opus|sonnet|as an ai|language model|llm)\b", re.I)
PROCESS_FATAL = re.compile(r"\b(panelists?|review panel|consensus panel|multi-model|reviewers? agreed|round[- ]?[123]\b|"
                           r"confidence:? ?\d+|slot P\d)", re.I)
PROCESS_WORDS = re.compile(r"\b(panel|consensus)\b", re.I)
FIX_MARKER = re.compile(r"(?im)^\s*(\*\*|__)?suggested fix|^`{3,}suggestion")
GENERIC_BODY = {"COMMENT": "See the inline comments.", "REQUEST_CHANGES": "Requesting changes; see the inline comments."}


class ApiError(Exception):
    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


# ---------------------------------------------------------------- utilities

def die(msg: str, code: int = 2):
    print(f"error: {msg}", file=sys.stderr)
    sys.exit(code)


def log(msg: str) -> None:
    print(msg, file=sys.stderr)


def run(cmd, cwd=None, env=None, check=True, stdin=None):
    proc = subprocess.run(cmd, cwd=cwd, env=env, text=True, capture_output=True, input=stdin)
    if check and proc.returncode != 0:
        die(f"`{' '.join(map(str, cmd))[:300]}` failed ({proc.returncode}): {proc.stderr.strip()[:2000]}")
    return proc


def write_json(path: Path, data) -> None:
    tmp = Path(f"{path}.tmp")
    tmp.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n")
    os.replace(tmp, path)


def read_json(path: Path):
    return json.loads(Path(path).read_text())


def short(sha) -> str:
    return (sha or "")[:10]


def digest(text: str) -> str:
    return hashlib.sha256(text.strip().encode()).hexdigest()[:16]


def now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def parse_ts(value):
    """Azure DevOps timestamps carry 2–7 fractional digits; normalize before comparing."""
    from datetime import datetime
    if not value:
        return None
    m = re.match(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?", value)
    return datetime.fromisoformat(m.group(1) + "." + (m.group(2) or "0")[:6].ljust(6, "0")) if m else None


def html_to_text(value) -> str:
    if not value:
        return ""
    text = re.sub(r"(?i)<br\s*/?>|</(p|div|li|h\d)>", "\n", str(value))
    text = re.sub(r"<[^>]+>", "", text)
    for a, b in (("&nbsp;", " "), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", '"'), ("&#39;", "'"), ("&amp;", "&")):
        text = text.replace(a, b)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


# ---------------------------------------------------------------- target resolution

ADO_PATTERNS = [
    re.compile(r"^https?://(?:[^@/]+@)?dev\.azure\.com/(?P<org>[^/]+)/(?P<project>[^/]+)/_git/(?P<repo>[^/?#]+)"
               r"(?:/pullrequest/(?P<id>\d+))?", re.I),
    re.compile(r"^https?://(?:[^@/]+@)?(?P<org>[^./]+)\.visualstudio\.com/(?:DefaultCollection/)?(?P<project>[^/]+)"
               r"/_git/(?P<repo>[^/?#]+)(?:/pullrequest/(?P<id>\d+))?", re.I),
    re.compile(r"^(?:ssh://)?git@ssh\.dev\.azure\.com:(?:22/)?v3/(?P<org>[^/]+)/(?P<project>[^/]+)/(?P<repo>[^/]+?)/?$",
               re.I),
    re.compile(r"^(?:ssh://)?[^@]+@vs-ssh\.visualstudio\.com:(?:22/)?v3/(?P<org>[^/]+)/(?P<project>[^/]+)"
               r"/(?P<repo>[^/]+?)/?$", re.I),
]
GH_PATTERNS = [
    re.compile(r"^https?://(?:[^@/]+@)?(?P<host>[^/]+)/(?P<owner>[^/]+)/(?P<repo>[^/?#]+?)(?:\.git)?"
               r"(?:/pull/(?P<id>\d+))?(?:[/?#].*)?$", re.I),
    re.compile(r"^(?:ssh://)?git@(?P<host>[^:/]+)[:/](?P<owner>[^/]+)/(?P<repo>[^/]+?)(?:\.git)?/?$", re.I),
]


def parse_remote(url: str):
    url = url.strip()
    for pattern in ADO_PATTERNS:
        m = pattern.match(url)
        if m:
            d = m.groupdict()
            return {"platform": "ado", "org": urllib.parse.unquote(d["org"]),
                    "project": urllib.parse.unquote(d["project"]), "repo": urllib.parse.unquote(d["repo"]),
                    "id": int(d["id"]) if d.get("id") else None}
    for pattern in GH_PATTERNS:
        m = pattern.match(url)
        if m:
            d = m.groupdict()
            return {"platform": "github", "host": d["host"].lower(), "owner": d["owner"], "repo": d["repo"],
                    "id": int(d["id"]) if d.get("id") else None}
    return None


def same_repo(a, b) -> bool:
    if not a or not b or a["platform"] != b["platform"]:
        return False
    keys = ("org", "project", "repo") if a["platform"] == "ado" else ("host", "owner", "repo")
    return all(str(a[k]).lower() == str(b[k]).lower() for k in keys)


def repo_remote(repo_dir):
    if not repo_dir:
        return None
    proc = run(["git", "-C", str(repo_dir), "remote", "get-url", "origin"], check=False)
    return parse_remote(proc.stdout.strip()) if proc.returncode == 0 else None


def resolve_target(pr_arg: str, repo_dir: str):
    remote = repo_remote(repo_dir)
    if re.match(r"^(https?://|git@|ssh://)", pr_arg.strip(), re.I):
        target = parse_remote(pr_arg)
        if not target or not target.get("id"):
            die(f"cannot parse a pull request URL from {pr_arg!r}")
    else:
        digits = re.sub(r"\D", "", pr_arg)
        if not digits:
            die(f"cannot find a pull request number in {pr_arg!r}")
        if not remote:
            die("give a full PR URL, or run from (or pass --repo-dir to) a clone of the PR's repository")
        target = dict(remote, id=int(digits))
    target["local_clone"] = str(Path(repo_dir).resolve()) if same_repo(target, remote) else None
    return target


# ---------------------------------------------------------------- diff parsing and comment validation

def unquote_git_path(path: str) -> str:
    path = path.strip()
    if path.startswith('"') and path.endswith('"'):
        path = bytes(path[1:-1], "utf-8").decode("unicode_escape").encode("latin-1").decode("utf-8", "replace")
    return path


def parse_diff(text: str) -> dict:
    """Hunk ranges and changed lines per file: right = post-image (added lines), left = pre-image (removed lines)."""
    right, left = {}, {}
    cur_r = cur_l = None
    old_path = None
    old_left = new_left = 0
    lno = rno = 0
    for line in text.splitlines():
        if (cur_r is not None or cur_l is not None) and (old_left > 0 or new_left > 0):
            if line.startswith("+"):
                if cur_r is not None:
                    cur_r["changed"].append(rno)
                rno += 1
                new_left -= 1
            elif line.startswith("-"):
                if cur_l is not None:
                    cur_l["changed"].append(lno)
                lno += 1
                old_left -= 1
            elif line.startswith("\\"):
                continue
            else:
                rno += 1
                lno += 1
                old_left -= 1
                new_left -= 1
            continue
        if line.startswith("diff --git "):
            cur_r = cur_l = old_path = None
        elif line.startswith("--- "):
            path = unquote_git_path(line[4:].split("\t")[0])
            old_path = None if path == "/dev/null" else (path[2:] if path.startswith("a/") else path)
        elif line.startswith("+++ "):
            path = unquote_git_path(line[4:].split("\t")[0])
            cur_r = None if path == "/dev/null" else right.setdefault(path[2:] if path.startswith("b/") else path,
                                                                     {"hunks": [], "changed": []})
            cur_l = left.setdefault(old_path, {"hunks": [], "changed": []}) if old_path else None
        elif line.startswith("@@") and (cur_r is not None or cur_l is not None):
            m = re.match(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", line)
            if not m:
                continue
            lno, old_left = int(m.group(1)), int(m.group(2)) if m.group(2) is not None else 1
            rno, new_left = int(m.group(3)), int(m.group(4)) if m.group(4) is not None else 1
            if cur_r is not None and new_left:
                cur_r["hunks"].append([rno, rno + new_left - 1])
            if cur_l is not None and old_left:
                cur_l["hunks"].append([lno, lno + old_left - 1])
    return {"right": right, "left": left}


def load_comments(path: Path):
    try:
        data = read_json(path)
    except (OSError, json.JSONDecodeError) as err:
        die(f"cannot read comments file {path}: {err}")
    if isinstance(data, list):
        data = {"comments": data}
    if not isinstance(data, dict) or not isinstance(data.get("comments", []), list):
        die("comments file must be a list of comments or an object with a \"comments\" list")
    comments, problems = data.get("comments") or [], []
    for i, c in enumerate(comments):
        if not isinstance(c, dict):
            problems.append(f"comment #{i + 1} is not an object")
            continue
        c.setdefault("key", f"C{i + 1}")
        try:
            c["line"] = int(c["line"])
            c["start_line"] = int(c.get("start_line") or c["line"])
        except (KeyError, TypeError, ValueError):
            problems.append(f"{c['key']}: line/start_line must be integers")
            continue
        if not isinstance(c.get("path"), str) or not c["path"].strip():
            problems.append(f"{c['key']}: path is required")
        if not isinstance(c.get("body"), str):
            problems.append(f"{c['key']}: body must be a string")
        if c.get("severity") not in ("blocking", "suggestion"):
            problems.append(f"{c['key']}: severity must be blocking or suggestion (info findings are never posted)")
        c["path"] = str(c.get("path", "")).lstrip("/")
        c["side"] = str(c.get("side") or "right").lower()
        c["body"] = c.get("body") if isinstance(c.get("body"), str) else ""
    if problems:
        die("invalid comments file:\n  " + "\n  ".join(problems))
    return data, comments


def fingerprint(path, side, start, end, body) -> str:
    return digest(f"{path}|{side}|{start}|{end}|{body.strip()}")


def body_problems(label, text, errors, warnings):
    if SECRET_HINTS.search(text):
        errors.append(f"{label}: looks like it contains a secret; never quote secret values")
    if MODEL_WORDS.search(text):
        errors.append(f"{label}: names a model or AI ({MODEL_WORDS.search(text).group(0)!r}); write as a human reviewer")
    if PROCESS_FATAL.search(text):
        errors.append(f"{label}: mentions the review process ({PROCESS_FATAL.search(text).group(0)!r}); remove it")
    elif PROCESS_WORDS.search(text):
        warnings.append(f"{label}: mentions {PROCESS_WORDS.search(text).group(0)!r}; fine only if it is about the code")


def check_comments(out: Path, comments, args, platform: str, review_body: str = ""):
    """Errors block publishing; warnings are for the coordinator to judge."""
    maps = parse_diff((out / "diff.patch").read_text(errors="replace"))
    strict_hunk = platform == "github" or not getattr(args, "loose", False)
    errors, warnings = [], []
    if review_body:
        body_problems("review_body", review_body, errors, warnings)
        if len(review_body) > 200 or "\n\n" in review_body.strip():
            errors.append("review_body must be one short neutral line; findings belong in inline comments")
    limit = getattr(args, "max_comments", 6)
    if len(comments) > limit:
        errors.append(f"{len(comments)} comments exceed the cap of {limit}; consolidate by root cause or report the "
                      "rest to the user (raise --max-comments only if the user asked)")
    seen = set()
    for c in comments:
        k, path, start, end, side, body = c["key"], c["path"], c["start_line"], c["line"], c["side"], c["body"]
        if k in seen:
            errors.append(f"{k}: duplicate key")
        seen.add(k)
        if side not in ("right", "left"):
            errors.append(f"{k}: side must be right or left")
            continue
        if start > end or start < 1:
            errors.append(f"{k}: invalid range {start}-{end}")
        info = maps[side].get(path)
        if info is None:
            errors.append(f"{k}: {path} has no {side}-side lines in this PR's diff")
        else:
            if not next((h for h in info["hunks"] if h[0] <= start and end <= h[1]), None):
                (errors if strict_hunk else warnings).append(
                    f"{k}: {path}:{start}-{end} ({side}) is not inside one diff hunk {info['hunks'][:8]}")
            if not any(start <= n <= end for n in info["changed"]):
                (warnings if getattr(args, "allow_context_anchors", False) else errors).append(
                    f"{k}: {path}:{start}-{end} has no {'added' if side == 'right' else 'removed'} line; anchor on the "
                    "changed line (or pass --allow-context-anchors when the finding is about adjacent context)")
        if not body.strip():
            errors.append(f"{k}: empty body")
            continue
        body_problems(f"{k} body", body, errors, warnings)
        if not FIX_MARKER.search(body):
            errors.append(f"{k}: no '**Suggested fix**' section or suggestion block; every comment needs a fix")
        if "```" not in body and not re.search(r"(?m)^>", body):
            warnings.append(f"{k}: the fix has no code block or quoted replacement text")
        if len(body) > 4000:
            warnings.append(f"{k}: body is {len(body)} chars; tighten it")
        for fence in re.finditer(r"(?m)^(`{3,})suggestion[ \t]*$", body):
            if side == "left":
                errors.append(f"{k}: suggestion blocks only apply to right-side (post-image) anchors")
            rest = body[fence.end():]
            close = re.search(rf"(?m)^{fence.group(1)}[ \t]*$", rest)
            inner = rest[:close.start()] if close else rest
            if not close or re.search(rf"(?m)^`{{{len(fence.group(1))},}}", inner):
                errors.append(f"{k}: suggestion block is unterminated or contains a fence as long as its own; widen the "
                              "outer fence (````suggestion)")
            if "******" in inner:
                errors.append(f"{k}: suggestion block contains masked text (******); applying it would corrupt code")
            warnings.append(f"{k}: suggestion replaces lines {start}-{end} exactly; confirm it is the complete "
                            "replacement for that range")
    return errors, warnings


def validate_or_die(out, comments, args, platform, review_body=""):
    errors, warnings = check_comments(out, comments, args, platform, review_body)
    for w in warnings:
        log(f"warning: {w}")
    if errors:
        die("comment validation failed:\n  " + "\n  ".join(errors))


def publish_guard(meta, args, what):
    """Own and draft PRs get findings in the session, not on the PR, unless the user explicitly asked."""
    if getattr(args, "force_publish", False):
        return
    problems = (["this is your own PR"] if meta.get("author_is_me") else []) + \
               (["the PR is a draft"] if meta.get("is_draft") else [])
    if problems:
        die(f"refusing to {what}: " + "; ".join(problems) + " (use --force-publish only if the user explicitly asked)")


def vote_guard(meta, vote, comments, args):
    """The skill's vote policy, enforced. --force-vote exists only for an explicit user request."""
    blocking = any(c.get("severity") == "blocking" for c in comments)
    if not vote:
        if blocking and not getattr(args, "no_vote", False) and not meta.get("author_is_me") and not meta.get("is_draft"):
            die("blocking comments need --vote wait (or --no-vote when the user asked not to vote)")
        return
    if getattr(args, "force_vote", False):
        return
    problems = []
    if meta.get("author_is_me"):
        problems.append("this is your own PR")
    if meta.get("is_draft"):
        problems.append("the PR is a draft")
    if vote == "approve" and comments:
        problems.append("approving while posting findings")
    if vote in ("wait", "reject") and not blocking:
        problems.append(f"{vote} without a blocking comment")
    if vote == "suggestions" and meta["platform"] == "ado":
        problems.append("the policy leaves the vote unchanged when only suggestions are posted")
    if vote == "reset" and meta["platform"] == "github":
        problems.append("GitHub has no vote reset; omit --vote")
    if problems:
        die("refusing to vote: " + "; ".join(problems) + " (use --force-vote only if the user explicitly asked)")


def target_overlap(meta, live_target):
    """Files this PR touches that the target branch changed since the review (approval would be stale)."""
    if not live_target or live_target == meta["target_sha"]:
        return []
    repo_dir = meta["repo_dir"]
    if not have_commit(repo_dir, live_target):
        fetch_refs(repo_dir, [meta["target_ref"]], [live_target])
    if not have_commit(repo_dir, live_target):
        return ["<unknown: could not fetch the new target>"]
    moved = set(git(repo_dir, "diff", "-z", "--name-only", meta["target_sha"], live_target).stdout.split("\0"))
    mine = {f["path"] for f in meta.get("files") or []} | {f["old_path"] for f in meta.get("files") or []
                                                         if f.get("old_path")}
    return sorted(moved & mine)


def snapshot_guard(meta, live, approving):
    """Refuse to write when the PR left the reviewed state; refuse approval when the target changed reviewed files."""
    if live["status"] not in ("active", "open"):
        die(f"PR is {live['status']}; nothing to publish")
    if live["head"] != meta["head_sha"]:
        die(f"PR head moved from {short(meta['head_sha'])} to {short(live['head'])} since the review; fetch again and "
            "review the new head")
    if bool(live["draft"]) != bool(meta.get("is_draft")):
        die(f"PR draft state changed to {live['draft']} since the review; fetch again")
    if live.get("target") and live["target"] != meta["target_sha"]:
        overlap = target_overlap(meta, live["target"])
        log(f"note: target branch moved {short(meta['target_sha'])} -> {short(live['target'])} since the review"
            + (f"; it changed files this PR touches: {overlap[:10]}" if overlap else "; no overlap with this PR"))
        if approving and overlap:
            die("the target branch changed files this PR touches since the review; re-review the new merge result "
                "before approving")


# ---------------------------------------------------------------- git helpers

GIT_ENV = None  # set once for Azure DevOps so fetches and lazy blob fetches can authenticate without prompting
NO_HOOKS = ("-c", "core.hooksPath=/dev/null")  # a PR can point hooksPath at files it controls


def git(repo_dir, *args, env=None, check=True):
    return run(["git", "-C", str(repo_dir), *args], env=env or GIT_ENV, check=check)


def have_commit(repo_dir, sha) -> bool:
    return bool(sha) and git(repo_dir, "cat-file", "-e", f"{sha}^{{commit}}", check=False).returncode == 0


def fetch_refs(repo_dir, refs, shas):
    """Fetch refs (then SHAs) until every wanted commit is present. Objects only: no refs or FETCH_HEAD written."""
    if all(have_commit(repo_dir, s) for s in shas if s):
        return
    for ref in [r for r in refs if r]:
        git(repo_dir, "fetch", "--no-tags", "--no-write-fetch-head", "--quiet", "origin", ref, check=False)
    for sha in [s for s in shas if s and not have_commit(repo_dir, s)]:
        git(repo_dir, "fetch", "--no-tags", "--no-write-fetch-head", "--quiet", "origin", sha, check=False)


def local_object_store(target):
    if not target.get("local_clone"):
        return None
    proc = git(target["local_clone"], "rev-parse", "--path-format=absolute", "--git-common-dir", check=False)
    path = proc.stdout.strip()
    return path if proc.returncode == 0 and path and Path(path).is_dir() else None


def prepare_repo(target, out: Path, ado=None) -> Path:
    """A scratch clone under the run directory. It borrows objects from the user's clone (read-only alternates) when
    there is one, so nothing the review does (fetches, worktrees, installs that edit git config) touches that clone."""
    dest = out / "repo"
    if target["platform"] == "ado":
        url = (f"https://dev.azure.com/{urllib.parse.quote(target['org'])}/{urllib.parse.quote(target['project'])}"
               f"/_git/{urllib.parse.quote(target['repo'])}")
        # Later git commands (checkouts at other commits) may fetch blobs lazily and cannot prompt; this helper
        # resolves a token the same way this script does (env, then az with tenant fallback). Nothing is stored.
        helper = f"!'{sys.executable}' '{Path(__file__).resolve()}' credential"
        key = "credential.helper"
    else:
        helper = f"!{shutil.which('gh') or 'gh'} auth git-credential"
        key = f"credential.https://{target['host']}.helper"
        url = f"https://{target['host']}/{target['owner']}/{target['repo']}.git"
    if (dest / ".git").exists():
        if not same_repo(repo_remote(dest), dict(target)):
            die(f"{dest} is a clone of a different repository; use a fresh --out directory")
    else:
        reference = local_object_store(target)
        shape = ["--reference", reference] if reference else ["--filter=blob:none"]
        env = ado.git_env() if ado else None
        run(["git", *NO_HOOKS, "-c", f"{key}=", "-c", f"{key}={helper}", "clone", "--quiet", "--no-checkout", *shape,
             url, str(dest)], env=env)
    run(["git", "-C", str(dest), "config", "--unset-all", key], check=False)
    run(["git", "-C", str(dest), "config", key, ""])
    run(["git", "-C", str(dest), "config", "--add", key, helper])
    run(["git", "-C", str(dest), "config", "core.hooksPath", "/dev/null"])
    return dest


def changed_files(repo_dir, base, head):
    status = git(repo_dir, "diff", "--no-color", "-z", "--name-status", "-M", base, head).stdout.split("\0")
    numstat = git(repo_dir, "diff", "--no-color", "-z", "--numstat", "-M", base, head).stdout.split("\0")
    files, i = {}, 0
    while i < len(status) and status[i]:
        code = status[i]
        if code[:1] in ("R", "C"):
            files[status[i + 2]] = {"path": status[i + 2], "status": code[0], "old_path": status[i + 1]}
            i += 3
        else:
            files[status[i + 1]] = {"path": status[i + 1], "status": code[0], "old_path": None}
            i += 2
    i = 0
    while i < len(numstat) and numstat[i]:
        added, deleted, path = numstat[i].split("\t", 2)
        if path == "":
            path = numstat[i + 2]
            i += 3
        else:
            i += 1
        if path in files:
            files[path].update(additions=None if added == "-" else int(added),
                               deletions=None if deleted == "-" else int(deleted))
    for f in files.values():
        f["generated_or_lock"] = bool(GENERATED_HINTS.search(f["path"]))
    return list(files.values())


def write_diff(out: Path, repo_dir, base, head):
    (out / "diff.patch").write_text(git(repo_dir, "diff", "--no-color", "--no-ext-diff", "-M", base, head).stdout)
    stat = git(repo_dir, "diff", "--no-color", "--shortstat", base, head).stdout.strip()
    return changed_files(repo_dir, base, head), stat


def tree_entries(repo_dir, rev, paths):
    """Mode and object ID for the given paths at rev (queried in batches; absent paths are omitted)."""
    entries, paths = {}, sorted(paths)
    for i in range(0, len(paths), 200):
        out = git(repo_dir, "ls-tree", "-r", "-z", "--full-tree", rev, "--", *paths[i:i + 200]).stdout
        for rec in out.split("\0"):
            if rec:
                info, path = rec.split("\t", 1)
                mode, _, oid = info.split()
                entries[path] = (mode, oid)
    return entries


def write_delta(out: Path, repo_dir, target_tip, prev_head, head, files):
    """Files the author changed since a previously reviewed head (exact mode and blob comparison), plus the delta."""
    if not have_commit(repo_dir, prev_head):
        die(f"previously reviewed commit {prev_head} is not available (force-pushed away?); run a full review "
            "without --since")
    prev_base = git(repo_dir, "merge-base", target_tip, prev_head).stdout.strip()
    base = git(repo_dir, "merge-base", target_tip, head).stdout.strip()
    prev_files = [p for p in git(repo_dir, "diff", "-z", "--name-only", "-M", prev_base, prev_head).stdout.split("\0")
                  if p]
    paths = set(prev_files) | {f["path"] for f in files} | {f["old_path"] for f in files if f.get("old_path")}
    before, after = tree_entries(repo_dir, prev_head, paths), tree_entries(repo_dir, head, paths)
    changed = sorted(p for p in paths if before.get(p) != after.get(p))
    write_json(out / "delta-files.json", {"since": prev_head, "changed_since": changed})
    fast_forward = git(repo_dir, "merge-base", "--is-ancestor", prev_head, head, check=False).returncode == 0
    merges = git(repo_dir, "rev-list", "--merges", f"{prev_head}..{head}").stdout.split()
    if fast_forward and not merges:
        delta = git(repo_dir, "diff", "--no-color", "-M", prev_head, head, "--", *changed).stdout if changed else ""
        (out / "delta.patch").write_text(delta)
        return {"since": prev_head, "kind": "fast-forward", "file": "delta.patch", "changed_files": changed}
    rd = git(repo_dir, "range-diff", "--no-color", f"{prev_base}..{prev_head}", f"{base}..{head}", check=False)
    (out / "delta.rangediff").write_text(rd.stdout if rd.returncode == 0 else f"range-diff failed: {rd.stderr}")
    if rd.returncode != 0:
        return {"since": prev_head, "kind": "full-review-needed", "changed_files": changed,
                "note": "range-diff failed; review the whole PR"}
    return {"since": prev_head, "kind": "rebased-or-merged", "file": "delta.rangediff", "changed_files": changed,
            "note": "history was rewritten or merged; review changed_files in the current diff"}


def line_length(repo_dir, sha, path, line):
    if not repo_dir or not sha:
        return None
    shown = git(repo_dir, "show", f"{sha}:{path}", check=False)
    lines = shown.stdout.split("\n") if shown.returncode == 0 else []
    return len(lines[line - 1]) if 0 < line <= len(lines) else None


# ---------------------------------------------------------------- Azure DevOps

def ado_secret():
    """(kind, value): an Entra token from ADO_TOKEN / SYSTEM_ACCESSTOKEN or az (with tenant fallback), or a PAT."""
    token = os.environ.get("ADO_TOKEN") or os.environ.get("SYSTEM_ACCESSTOKEN")
    if token:
        return "token", token
    pat = os.environ.get("ADO_PAT") or os.environ.get("AZURE_DEVOPS_EXT_PAT")
    if pat:
        return "pat", pat
    for tenant in dict.fromkeys([os.environ.get("ADO_TENANT"), None, MS_TENANT]):
        cmd = ["az", "account", "get-access-token", "--resource", ADO_RESOURCE, "--query", "accessToken", "-o",
               "tsv"] + (["--tenant", tenant] if tenant else [])
        proc = run(cmd, check=False)
        if proc.returncode == 0 and proc.stdout.strip():
            return "token", proc.stdout.strip()
    die("no Azure DevOps token: run `az login` (or set ADO_TOKEN or ADO_PAT)")


class Ado:
    def __init__(self, target):
        self.t = target
        self.base = f"https://dev.azure.com/{urllib.parse.quote(target['org'])}"
        self.repo_path = (f"/{urllib.parse.quote(target['project'])}/_apis/git/repositories/"
                          f"{urllib.parse.quote(target['repo'])}")
        self._auth = None

    def auth(self) -> str:
        if not self._auth:
            kind, secret = ado_secret()
            self._auth = f"Bearer {secret}" if kind == "token" else \
                "Basic " + base64.b64encode(f":{secret}".encode()).decode()
        return self._auth

    def call(self, method, path, body=None, api="7.1", allow_404=False):
        """Reads and idempotent writes (PUT, PATCH) retry on throttling and 5xx; POST never retries."""
        url = path if path.startswith("http") else self.base + path
        if api:
            url += ("&" if "?" in url else "?") + f"api-version={api}"
        data = None if body is None else json.dumps(body).encode()
        headers = {"Authorization": self.auth(), "Accept": "application/json"}
        if data is not None:
            headers["Content-Type"] = "application/json"
        attempts = 1 if method == "POST" else 4
        for attempt in range(attempts):
            request = urllib.request.Request(url, data=data, method=method, headers=headers)
            try:
                with urllib.request.urlopen(request, timeout=120) as response:
                    raw = response.read()
                    if "html" in (response.headers.get("Content-Type") or ""):
                        raise ApiError(f"{method} {url}: got a sign-in page; the token is not valid here")
                    return json.loads(raw) if raw else {}
            except urllib.error.HTTPError as err:
                if err.code == 404 and allow_404:
                    return None
                if err.code in (429, 500, 502, 503, 504) and attempt < attempts - 1:
                    time.sleep(int(err.headers.get("Retry-After") or 2 * 2 ** attempt))
                    continue
                raise ApiError(f"{method} {url} -> HTTP {err.code}: {err.read().decode(errors='replace')[:1500]}",
                               err.code)
            except urllib.error.URLError as err:
                if attempt < attempts - 1:
                    time.sleep(2 * 2 ** attempt)
                    continue
                raise ApiError(f"{method} {url} failed: {err}")
        raise ApiError(f"{method} {url} failed")

    def pr_path(self, suffix=""):
        return f"{self.repo_path}/pullRequests/{self.t['id']}{suffix}"

    def git_env(self):
        global GIT_ENV
        if GIT_ENV is None:
            env = dict(os.environ, GIT_TERMINAL_PROMPT="0", GCM_INTERACTIVE="never")
            n = int(env.get("GIT_CONFIG_COUNT", "0") or 0)
            env.update({"GIT_CONFIG_COUNT": str(n + 1), f"GIT_CONFIG_KEY_{n}": "http.extraheader",
                        f"GIT_CONFIG_VALUE_{n}": f"AUTHORIZATION: {self.auth()}"})
            GIT_ENV = env
        return GIT_ENV

    def me(self):
        user = (self.call("GET", "/_apis/connectionData", api=None) or {}).get("authenticatedUser") or {}
        return {"id": user.get("id"), "name": user.get("providerDisplayName") or user.get("customDisplayName")}

    def get_pr(self):
        pr = self.call("GET", self.pr_path(), allow_404=True)
        if pr is None:
            moved = self.call("GET", f"/{urllib.parse.quote(self.t['project'])}/_apis/git/pullrequests/{self.t['id']}",
                              allow_404=True)
            if moved is None:
                die(f"PR {self.t['id']} not found in {self.t['org']}/{self.t['project']}")
            self.t["repo"] = moved["repository"]["name"]
            self.t["local_clone"] = None
            self.repo_path = (f"/{urllib.parse.quote(self.t['project'])}/_apis/git/repositories/"
                              f"{urllib.parse.quote(self.t['repo'])}")
            pr = self.call("GET", self.pr_path())
        return pr

    def changes(self, iteration, compare_to=0):
        entries, skip = [], 0
        while True:
            page = self.call("GET", self.pr_path(f"/iterations/{iteration}/changes?$top=2000&$skip={skip}"
                                                 f"&$compareTo={compare_to}"))
            entries += page.get("changeEntries") or []
            if not page.get("nextSkip"):
                return entries
            skip = page["nextSkip"]


def ado_client(meta):
    return Ado({k: meta[k] for k in ("org", "project", "repo", "id")})


def ado_fresh(ado, meta, approving=False):
    """Refuse to write unless the PR is still in the reviewed state."""
    pr = ado.call("GET", ado.pr_path())
    snapshot_guard(meta, {"status": pr.get("status"), "head": (pr.get("lastMergeSourceCommit") or {}).get("commitId"),
                          "draft": bool(pr.get("isDraft")),
                          "target": (pr.get("lastMergeTargetCommit") or {}).get("commitId")}, approving)
    return pr


def ado_normalize_threads(raw_threads, me):
    threads, my_iterations = [], []
    for t in raw_threads:
        comments = [c for c in t.get("comments", []) if c.get("commentType") != "system" and not c.get("isDeleted")]
        if not comments:
            continue
        ctx = t.get("threadContext") or {}
        first = comments[0].get("author") or {}
        mine = bool(me.get("id")) and first.get("id") == me["id"]
        it_ctx = (t.get("pullRequestThreadContext") or {}).get("iterationContext") or {}
        if mine and it_ctx.get("secondComparingIteration"):
            my_iterations.append(it_ctx["secondComparingIteration"])
        side = "left" if ctx.get("leftFileStart") and not ctx.get("rightFileStart") else "right"
        threads.append({
            "id": t["id"], "status": t.get("status"), "mine": mine, "author": first.get("displayName"),
            "bot": "@" not in (first.get("uniqueName") or ""),
            "path": (ctx.get("filePath") or "").lstrip("/") or None, "side": side,
            "line": (ctx.get(f"{side}FileStart") or {}).get("line"),
            "end_line": (ctx.get(f"{side}FileEnd") or {}).get("line"),
            "iteration": it_ctx.get("secondComparingIteration"),
            "comments": [{"author": (c.get("author") or {}).get("displayName"), "date": c.get("publishedDate"),
                          "content": c.get("content")} for c in comments]})
    return threads, my_iterations


def ado_fetch(args, target, out: Path):
    ado = Ado(target)
    me = ado.me()
    pr = ado.get_pr()
    for _ in range(10):  # let Azure DevOps finish computing the merge before judging mergeability
        if pr.get("mergeStatus") not in (None, "notSet", "queued"):
            break
        time.sleep(3)
        pr = ado.call("GET", ado.pr_path())
    iterations = ado.call("GET", ado.pr_path("/iterations"))["value"]
    latest = iterations[-1]
    head = (pr.get("lastMergeSourceCommit") or latest.get("sourceRefCommit") or {}).get("commitId")
    target_tip = (pr.get("lastMergeTargetCommit") or latest.get("targetRefCommit") or {}).get("commitId")
    if not head or not target_tip:
        die("the PR has no source/target commit yet; try again after Azure DevOps computes the merge")
    merge_state = {"succeeded": "clean", "conflicts": "conflicts"}.get(pr.get("mergeStatus"),
                                                                       pr.get("mergeStatus") or "unknown")
    entries = ado.changes(latest["id"])
    change_ids = {e["item"]["path"].lstrip("/"): e["changeTrackingId"] for e in entries
                  if e.get("item", {}).get("path") and "changeTrackingId" in e}
    raw_threads = ado.call("GET", ado.pr_path("/threads"))["value"]
    wi_refs = ado.call("GET", ado.pr_path("/workitems")).get("value") or []
    work_items = []
    if wi_refs:
        ids = ",".join(str(w["id"]) for w in wi_refs[:200])
        fields = ("System.Id,System.WorkItemType,System.Title,System.State,System.Description,"
                  "Microsoft.VSTS.Common.AcceptanceCriteria,System.AreaPath,System.IterationPath")
        for w in ado.call("GET", f"/_apis/wit/workitems?ids={ids}&fields={fields}").get("value") or []:
            f = w.get("fields", {})
            work_items.append({"id": w["id"], "type": f.get("System.WorkItemType"), "title": f.get("System.Title"),
                               "state": f.get("System.State"), "area": f.get("System.AreaPath"),
                               "description": html_to_text(f.get("System.Description")),
                               "acceptance_criteria": html_to_text(f.get("Microsoft.VSTS.Common.AcceptanceCriteria"))})
    statuses = ado.call("GET", ado.pr_path("/statuses")).get("value") or []
    project_id = pr["repository"]["project"]["id"]
    artifact = urllib.parse.quote(f"vstfs:///CodeReview/CodeReviewId/{project_id}/{target['id']}", safe="")
    try:
        evals = ado.call("GET", f"/{urllib.parse.quote(target['project'])}/_apis/policy/evaluations?"
                                f"artifactId={artifact}", api="7.1-preview.1", allow_404=True) or {}
    except ApiError as err:
        evals = {"error": str(err)[:300]}
    commits = ado.call("GET", ado.pr_path("/commits?$top=500")).get("value") or []

    my_votes = []
    for t in raw_threads:
        props = t.get("properties") or {}
        if (props.get("CodeReviewThreadType") or {}).get("$value") != "VoteUpdate":
            continue
        ident = (t.get("identities") or {}).get(str((props.get("CodeReviewVotedByIdentity") or {}).get("$value"))) or {}
        if me.get("id") and (ident.get("id") == me["id"] or me["id"] in (ident.get("url") or "")):
            my_votes.append(parse_ts(t.get("publishedDate")))
    last_vote = max((v for v in my_votes if v), default=None)
    voted_iteration = max((i["id"] for i in iterations if parse_ts(i.get("createdDate")) and last_vote
                           and parse_ts(i.get("createdDate")) <= last_vote), default=None)

    threads, my_iterations = ado_normalize_threads(raw_threads, me)

    policies = [{"policy": ((e.get("configuration") or {}).get("type") or {}).get("displayName"),
                 "status": e.get("status"), "blocking": (e.get("configuration") or {}).get("isBlocking"),
                 "name": ((e.get("configuration") or {}).get("settings") or {}).get("displayName")
                         or ((e.get("configuration") or {}).get("settings") or {}).get("statusName")
                         or ((e.get("context") or {}).get("buildDefinitionName")),
                 "build_definition": ((e.get("configuration") or {}).get("settings") or {}).get("buildDefinitionId"),
                 "build_id": (e.get("context") or {}).get("buildId")} for e in evals.get("value") or []]
    my_vote = next((r.get("vote") for r in pr.get("reviewers") or [] if r.get("id") == me.get("id")), None)
    meta = {
        "platform": "ado", "org": target["org"], "project": target["project"], "repo": target["repo"],
        "repository_id": pr["repository"]["id"], "project_id": project_id, "id": target["id"],
        "url": f"https://dev.azure.com/{target['org']}/{urllib.parse.quote(target['project'])}/_git/"
               f"{urllib.parse.quote(target['repo'])}/pullrequest/{target['id']}",
        "title": pr.get("title"), "description": pr.get("description") or "",
        "author": (pr.get("createdBy") or {}).get("displayName"), "status": pr.get("status"),
        "is_draft": bool(pr.get("isDraft")), "merge_state": merge_state,
        "auto_complete": bool(pr.get("autoCompleteSetBy")),
        "source_ref": pr.get("sourceRefName"), "target_ref": pr.get("targetRefName"),
        "head_sha": head, "target_sha": target_tip,
        "merge_commit": (pr.get("lastMergeCommit") or {}).get("commitId") if merge_state == "clean" else None,
        "iteration": latest["id"], "iteration_base_sha": (latest.get("commonRefCommit") or {}).get("commitId"),
        "me": me, "my_vote": my_vote, "author_is_me": (pr.get("createdBy") or {}).get("id") == me.get("id"),
        "my_last_reviewed_iteration": max(my_iterations + ([voted_iteration] if voted_iteration else []), default=None),
        "my_vote_on_latest_iteration": bool(voted_iteration and voted_iteration == latest["id"]),
        "is_fork": bool(pr.get("forkSource")), "execution_trusted": not pr.get("forkSource"),
        "reviewers": [{"name": r.get("displayName"), "vote": r.get("vote"), "required": r.get("isRequired")}
                      for r in pr.get("reviewers") or []],
        "commits": [{"sha": c["commitId"], "message": (c.get("comment") or "").strip()} for c in commits],
        "work_items": work_items, "fetched_at": now(),
    }
    write_json(out / "raw-pr.json", pr)
    write_json(out / "raw-threads.json", raw_threads)
    write_json(out / "raw-iterations.json", iterations)
    write_json(out / "changes.json", {"iteration": latest["id"], "head": head, "change_tracking_ids": change_ids})
    write_json(out / "threads.json", threads)
    latest_status = {}
    for st in sorted(statuses, key=lambda x: (x.get("iterationId") or 0, x.get("id") or 0)):
        ctx = st.get("context") or {}
        latest_status[f"{ctx.get('genre', '')}/{ctx.get('name', '')}"] = {
            "state": st.get("state") or "notSet", "description": st.get("description"),
            "iteration": st.get("iterationId"), "updated": st.get("updatedDate") or st.get("creationDate")}
    write_json(out / "checks.json", {
        "statuses": [{"context": k, **v,
                      "current_iteration": None if v["iteration"] is None else v["iteration"] == latest["id"]}
                     for k, v in latest_status.items()],
        "policies": policies, "policy_error": evals.get("error")})

    repo_dir = prepare_repo(target, out, ado)
    ado.git_env()
    fetch_refs(repo_dir, [meta["source_ref"], meta["target_ref"], f"refs/pull/{target['id']}/merge"],
               [head, target_tip, meta["merge_commit"]])
    missing = [s for s in (head, target_tip) if not have_commit(repo_dir, s)]
    if missing:
        die(f"could not fetch commits {missing}")
    if meta["merge_commit"] and not have_commit(repo_dir, meta["merge_commit"]):
        meta["merge_commit"] = None
        meta["merge_state"] = "unknown"
    meta["merge_base"] = git(repo_dir, "merge-base", target_tip, head).stdout.strip()
    files, stat = write_diff(out, repo_dir, meta["merge_base"], head)
    meta.update(repo_dir=str(repo_dir), files=files, shortstat=stat)
    since = args.since
    if since == "auto":
        hint = meta["my_last_reviewed_iteration"]
        since = str(hint) if hint and hint < latest["id"] else None
    if since:
        prev = str(since)
        if re.fullmatch(r"\d+", prev) and len(prev) < 7:
            match = next((i for i in iterations if i["id"] == int(prev)), None)
            if not match:
                die(f"iteration {prev} not found (iterations 1..{latest['id']})")
            prev = match["sourceRefCommit"]["commitId"]
        fetch_refs(repo_dir, [], [prev])
        meta["delta"] = write_delta(out, repo_dir, target_tip, prev, head, files)
    write_json(out / "meta.json", meta)
    return meta


def ado_thread_key(t):
    ctx = t.get("threadContext") or {}
    side = "left" if ctx.get("leftFileStart") and not ctx.get("rightFileStart") else "right"
    return fingerprint((ctx.get("filePath") or "").lstrip("/"), side, (ctx.get(f"{side}FileStart") or {}).get("line"),
                       (ctx.get(f"{side}FileEnd") or {}).get("line"), ((t.get("comments") or [{}])[0].get("content") or ""))


def ado_post(args, out: Path, meta, comments, vote):
    ado = ado_client(meta)
    ado.git_env()
    ado_fresh(ado, meta, approving=vote == "approve")
    head = meta["head_sha"]
    iteration = ado.call("GET", ado.pr_path("/iterations"))["value"][-1]["id"]
    snapshot = read_json(out / "changes.json")
    change_ids = snapshot["change_tracking_ids"]
    if iteration != snapshot["iteration"]:
        die(f"iteration changed from {snapshot['iteration']} to {iteration}; fetch again and review it")
    posted_file = out / "posted.json"
    posted = read_json(posted_file) if posted_file.exists() else []
    by_key = {p["key"]: p for p in posted if p.get("head") == head and p.get("thread_id")}
    on_server = {ado_thread_key(t): t["id"] for t in ado.call("GET", ado.pr_path("/threads"))["value"]}
    plan = []
    for c in comments:
        fp = fingerprint(c["path"], c["side"], c["start_line"], c["line"], c["body"])
        if c["key"] in by_key:
            if by_key[c["key"]].get("fingerprint") != fp:
                die(f"{c['key']} was already posted with a different anchor or content; use a new key")
            log(f"skip {c['key']}: already posted (thread {by_key[c['key']]['thread_id']})")
            continue
        if fp in on_server:
            log(f"skip {c['key']}: an identical thread {on_server[fp]} already exists")
            continue
        side = c["side"]
        length = line_length(meta.get("repo_dir"), head if side == "right" else meta.get("merge_base"), c["path"],
                             c["line"])
        if length is None:
            if re.search(r"(?m)^`{3,}suggestion", c["body"]):
                die(f"{c['key']}: cannot read {c['path']}:{c['line']} to compute the end offset a suggestion needs")
            length = 0
        context = {"filePath": "/" + c["path"],
                   f"{side}FileStart": {"line": c["start_line"], "offset": 1},
                   f"{side}FileEnd": {"line": c["line"], "offset": length + 1}}
        payload = {"comments": [{"parentCommentId": 0, "content": c["body"], "commentType": 1}], "status": 1,
                   "threadContext": context}
        if c["path"] in change_ids:
            payload["pullRequestThreadContext"] = {
                "changeTrackingId": change_ids[c["path"]],
                "iterationContext": {"firstComparingIteration": 1, "secondComparingIteration": iteration}}
        elif not args.loose:
            die(f"{c['key']}: {c['path']} has no change-tracking ID in iteration {iteration}; the thread would not "
                "anchor to the diff (use --loose only for a legacy PR without iterations)")
        plan.append((c, fp, payload))
    write_json(out / "post-plan.json", [{"key": c["key"], "payload": p} for c, _, p in plan])
    if not args.apply:
        print(f"DRY RUN: would post {len(plan)} thread(s) at iteration {iteration} (head {short(head)})"
              + (f" and {ado_vote_phrase(meta, vote)}" if vote else ", vote unchanged")
              + f". Payloads: {out / 'post-plan.json'}. Re-run with --apply to publish.")
        return 0
    for c, fp, payload in plan:
        try:
            thread_id = ado.call("POST", ado.pr_path("/threads"), payload)["id"]
        except ApiError as err:  # the server may have created it anyway: reconcile before giving up
            time.sleep(5)
            again = {ado_thread_key(t): t["id"] for t in ado.call("GET", ado.pr_path("/threads"))["value"]}
            if fp not in again:
                die(f"{c['key']}: posting failed and no thread was created: {err}")
            thread_id = again[fp]
        posted.append({"key": c["key"], "thread_id": thread_id, "path": c["path"], "side": c["side"],
                       "start_line": c["start_line"], "line": c["line"], "head": head, "iteration": iteration,
                       "tracked": "pullRequestThreadContext" in payload, "fingerprint": fp,
                       "digest": digest(c["body"]), "posted_at": now()})
        write_json(posted_file, posted)
        print(f"posted {c['key']} -> thread {thread_id} {c['path']}:{c['start_line']}-{c['line']}")
    expected_vote = None
    if vote:
        expected_vote = ado_set_vote(ado, meta, vote)
    return ado_verify(out, meta, expected_vote)


def ado_vote_phrase(meta, vote):
    value = ADO_VOTES[vote]
    if meta.get("my_vote") == value and meta.get("my_vote_on_latest_iteration"):
        return f"leave the vote alone (already {vote} on the latest iteration)"
    if vote == "approve" and meta.get("my_vote") == 10:
        return f"re-approve for iteration {meta.get('iteration')} (isReapprove; your approval was on an older iteration)"
    return f"set the vote to {vote} ({value})"


def ado_set_vote(ado, meta, vote):
    """Cast the vote, skipping a no-op (same value already cast after the latest iteration was pushed)."""
    pr = ado_fresh(ado, meta, approving=vote == "approve")
    me = ado.me()
    current = next((r.get("vote") for r in pr.get("reviewers") or [] if r.get("id") == me["id"]), None)
    value = ADO_VOTES[vote]
    if current == value and meta.get("my_vote_on_latest_iteration"):
        print(f"vote unchanged: already {vote} ({value}) on the latest iteration")
        return value
    body = {"vote": value}
    if vote == "approve" and current == 10:
        body["isReapprove"] = True  # counts as sign-off on the latest iteration even though the value is unchanged
    result = ado.call("PUT", ado.pr_path(f"/reviewers/{me['id']}"), body)
    print(f"vote set: {result.get('displayName')} -> {result.get('vote')}"
          + (" (re-approved for the latest iteration)" if body.get("isReapprove") else ""))
    return value


def ado_verify(out: Path, meta, expected_vote=None):
    """Check what this review published at the reviewed head (older runs' entries are listed, not judged)."""
    ado = ado_client(meta)
    pr = ado.call("GET", ado.pr_path())
    me = ado.me()
    posted = read_json(out / "posted.json") if (out / "posted.json").exists() else []
    checks = []
    for p in [p for p in posted if p.get("head") == meta["head_sha"] and p.get("thread_id")]:
        thread = ado.call("GET", ado.pr_path(f"/threads/{p['thread_id']}"))
        ctx = thread.get("threadContext") or {}
        side = p.get("side", "right")
        ok = {"path": ctx.get("filePath", "").lstrip("/") == p["path"],
              "start": (ctx.get(f"{side}FileStart") or {}).get("line") == p["start_line"],
              "end": (ctx.get(f"{side}FileEnd") or {}).get("line") == p["line"],
              "content": digest((thread.get("comments") or [{}])[0].get("content") or "") == p["digest"],
              "tracking": bool((thread.get("pullRequestThreadContext") or {}).get("changeTrackingId"))
                          or not p.get("tracked")}
        checks.append({"key": p["key"], "thread_id": p["thread_id"], "status": thread.get("status"),
                       "url": f"{meta['url']}?discussionId={p['thread_id']}", **{f"{k}_ok": v for k, v in ok.items()}})
    vote = next((r.get("vote") for r in pr.get("reviewers") or [] if r.get("id") == me.get("id")), None)
    vote_ok = expected_vote is None or vote == expected_vote
    write_json(out / "receipt.json", {"pr": meta["id"], "url": meta["url"],
                                      "head": (pr.get("lastMergeSourceCommit") or {}).get("commitId"),
                                      "threads": checks, "my_vote": vote, "expected_vote": expected_vote,
                                      "verified_at": now()})
    bad = [c["key"] for c in checks if not all(v for k, v in c.items() if k.endswith("_ok"))]
    print(f"verified {len(checks) - len(bad)}/{len(checks)} thread(s) at {short(meta['head_sha'])}; my vote = {vote}"
          + (f"; MISMATCH in {bad} (see receipt.json)" if bad else "")
          + ("" if vote_ok else f"; VOTE MISMATCH (expected {expected_vote})"))
    return 1 if bad or not vote_ok else 0


def ado_resolve(args, meta):
    ado = ado_client(meta)
    ado_fresh(ado, meta)
    me = ado.me()
    thread = ado.call("GET", ado.pr_path(f"/threads/{args.thread}"))
    first = ((thread.get("comments") or [{}])[0].get("author") or {})
    if first.get("id") != me["id"] and not args.force:
        die(f"thread {args.thread} was started by {first.get('displayName')}, not you; never resolve other "
            "reviewers' threads")
    if thread.get("status") not in ("active", "pending"):
        print(f"thread {args.thread} is already {thread.get('status')}")
        return 0
    if not args.apply:
        print(f"DRY RUN: would mark thread {args.thread} fixed" + (" and reply" if args.reply else ""))
        return 0
    if args.reply:
        ado.call("POST", ado.pr_path(f"/threads/{args.thread}/comments"),
                 {"content": args.reply, "parentCommentId": 1, "commentType": 1})
    ado.call("PATCH", ado.pr_path(f"/threads/{args.thread}"), {"status": 2})  # 2 = fixed
    status = ado.call("GET", ado.pr_path(f"/threads/{args.thread}")).get("status")
    print(f"thread {args.thread} is now {status}")
    return 0 if status == "fixed" else 1


def ado_reply(args, meta, body):
    """Follow up in an existing thread (for example, a fix that is incomplete). Leaves its status alone."""
    ado = ado_client(meta)
    ado_fresh(ado, meta)
    thread = ado.call("GET", ado.pr_path(f"/threads/{args.thread}"))
    if any(digest(c.get("content") or "") == digest(body) for c in thread.get("comments") or []):
        print(f"reply already present in thread {args.thread}")
        return 0
    if not args.apply:
        print(f"DRY RUN: would reply in thread {args.thread} ({len(body)} chars)")
        return 0
    try:
        ado.call("POST", ado.pr_path(f"/threads/{args.thread}/comments"),
                 {"content": body, "parentCommentId": 1, "commentType": 1})
    except ApiError as err:
        time.sleep(5)
        again = ado.call("GET", ado.pr_path(f"/threads/{args.thread}"))
        if not any(digest(c.get("content") or "") == digest(body) for c in again.get("comments") or []):
            die(f"reply failed: {err}")
    print(f"replied in thread {args.thread}")
    return 0



class Gh:
    def __init__(self, target):
        self.t = target
        self.host = target["host"]
        self.slug = f"{target['owner']}/{target['repo']}"
        self.repo_flag = self.slug if self.host == "github.com" else f"{self.host}/{self.slug}"

    def _base(self):
        return ["gh", "api"] + ([] if self.host == "github.com" else ["--hostname", self.host])

    def api(self, path, method="GET", body=None, paginate=False, allow_fail=False):
        cmd = self._base() + (["-X", method] if method != "GET" else [])
        if paginate:
            cmd += ["--paginate", "--slurp"]
        if body is not None:
            cmd += ["--input", "-"]
        proc = run(cmd + [path], stdin=None if body is None else json.dumps(body), check=False)
        if proc.returncode != 0:
            if allow_fail:
                return None
            raise ApiError(f"gh api {method} {path} failed: {(proc.stderr or proc.stdout).strip()[:1500]}")
        data = json.loads(proc.stdout or "null")
        if paginate and isinstance(data, list):
            flat = []
            for page in data:
                flat += page if isinstance(page, list) else [page]
            return flat
        return data

    def graphql(self, query, **variables):
        cmd = self._base() + ["graphql", "-f", f"query={query}"]
        for k, v in variables.items():
            if v is not None:
                cmd += ["-F" if isinstance(v, int) else "-f", f"{k}={v}"]
        proc = run(cmd, check=False)
        if proc.returncode != 0:
            raise ApiError(f"gh graphql failed: {(proc.stderr or proc.stdout).strip()[:1500]}")
        return json.loads(proc.stdout)


THREADS_QUERY = """query($owner:String!,$repo:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$repo){
pullRequest(number:$number){reviewThreads(first:100,after:$cursor){pageInfo{hasNextPage endCursor}
nodes{id isResolved isOutdated path line startLine diffSide comments(first:50){nodes{databaseId author{login __typename}
body createdAt}}}}}}}"""


def gh_client(meta):
    return Gh({k: meta[k] for k in ("host", "owner", "repo", "id")})


def gh_fresh(gh, meta, approving=False):
    pr = gh.api(f"repos/{gh.slug}/pulls/{meta['id']}")
    status = "merged" if pr.get("merged") else pr.get("state")
    snapshot_guard(meta, {"status": status, "head": pr["head"]["sha"], "draft": bool(pr.get("draft")),
                          "target": pr["base"]["sha"]}, approving)
    return pr


def gh_collect_threads(gh, target, me):
    threads, cursor = [], None
    while True:
        page = gh.graphql(THREADS_QUERY, owner=target["owner"], repo=target["repo"], number=target["id"], cursor=cursor)
        rt = page["data"]["repository"]["pullRequest"]["reviewThreads"]
        for n in rt["nodes"]:
            comments = n["comments"]["nodes"]
            author = (comments[0].get("author") or {}) if comments else {}
            threads.append({"id": n["id"], "status": "resolved" if n["isResolved"] else "active",
                            "outdated": n["isOutdated"], "path": n["path"], "line": n["line"],
                            "start_line": n["startLine"], "side": (n.get("diffSide") or "RIGHT").lower(),
                            "mine": author.get("login") == me, "author": author.get("login"),
                            "bot": author.get("__typename") == "Bot" or "[bot]" in (author.get("login") or ""),
                            "root_comment_id": comments[0]["databaseId"] if comments else None,
                            "comments": [{"author": (c.get("author") or {}).get("login"), "date": c["createdAt"],
                                          "content": c["body"]} for c in comments]})
        if not rt["pageInfo"]["hasNextPage"]:
            break
        cursor = rt["pageInfo"]["endCursor"]
    issue_comments = gh.api(f"repos/{gh.slug}/issues/{target['id']}/comments", paginate=True) or []
    reviews = gh.api(f"repos/{gh.slug}/pulls/{target['id']}/reviews", paginate=True) or []
    for c in issue_comments:
        user = c.get("user") or {}
        threads.append({"id": c["id"], "status": "general", "path": None, "line": None, "author": user.get("login"),
                        "mine": user.get("login") == me, "bot": user.get("type") == "Bot",
                        "comments": [{"author": user.get("login"), "date": c["created_at"], "content": c["body"]}]})
    for r in reviews:
        user = r.get("user") or {}
        if r.get("body"):
            threads.append({"id": r["id"], "status": f"review:{r['state']}", "path": None, "line": None,
                            "author": user.get("login"), "mine": user.get("login") == me,
                            "bot": user.get("type") == "Bot",
                            "comments": [{"author": user.get("login"), "date": r.get("submitted_at"),
                                          "content": r["body"]}]})
    return threads, reviews


def gh_fetch(args, target, out: Path):
    gh = Gh(target)
    me = (gh.api("user") or {}).get("login")
    rest = gh.api(f"repos/{gh.slug}/pulls/{target['id']}")
    for _ in range(10):  # GitHub computes mergeability in the background; null means "not yet"
        if rest.get("mergeable") is not None or rest.get("state") != "open":
            break
        time.sleep(3)
        rest = gh.api(f"repos/{gh.slug}/pulls/{target['id']}")
    view = json.loads(run(["gh", "pr", "view", str(target["id"]), "-R", gh.repo_flag, "--json",
                           "number,title,body,author,state,isDraft,url,commits,closingIssuesReferences,"
                           "reviewDecision,labels"]).stdout)
    threads, reviews = gh_collect_threads(gh, target, me)
    issues = []
    for ref in view.get("closingIssuesReferences") or []:
        repo_slug = (ref.get("repository") or {}).get("nameWithOwner") or gh.slug
        issue = gh.api(f"repos/{repo_slug}/issues/{ref['number']}", allow_fail=True) or {}
        issues.append({"number": ref["number"], "title": issue.get("title"), "state": issue.get("state"),
                       "body": issue.get("body") or ""})
    checks = run(["gh", "pr", "checks", str(target["id"]), "-R", gh.repo_flag, "--json",
                  "name,state,bucket,link,workflow"], check=False)
    try:  # gh exits non-zero when checks fail or are pending, which is exactly when the data matters
        checks_data = json.loads(checks.stdout) if checks.stdout.strip() else {"error": checks.stderr.strip()[:500]}
    except json.JSONDecodeError:
        checks_data = {"error": (checks.stderr or checks.stdout).strip()[:500]}
    my_reviews = [r for r in reviews if (r.get("user") or {}).get("login") == me]
    mergeable = rest.get("mergeable")
    merge_state = "clean" if mergeable else ("conflicts" if mergeable is False else "unknown")
    head_repo = (rest.get("head") or {}).get("repo") or {}
    meta = {
        "platform": "github", "host": target["host"], "owner": target["owner"], "repo": target["repo"],
        "id": target["id"], "url": view["url"], "title": view["title"], "description": view.get("body") or "",
        "author": (view.get("author") or {}).get("login"), "status": rest["state"], "is_draft": bool(rest.get("draft")),
        "merge_state": merge_state, "source_ref": rest["head"]["ref"], "target_ref": rest["base"]["ref"],
        "head_sha": rest["head"]["sha"], "target_sha": rest["base"]["sha"],
        "merge_commit": rest.get("merge_commit_sha") if mergeable else None,
        "head_repo": head_repo.get("full_name"),
        "is_fork": (head_repo.get("full_name") or "").lower() != ((rest.get("base") or {}).get("repo") or {}).get(
            "full_name", gh.slug).lower(),
        "is_public": not ((rest.get("base") or {}).get("repo") or {}).get("private", True),
        "author_association": rest.get("author_association"),
        "me": {"login": me}, "author_is_me": (view.get("author") or {}).get("login") == me,
        "my_vote": my_reviews[-1]["state"] if my_reviews else None,
        "my_last_reviewed_sha": my_reviews[-1].get("commit_id") if my_reviews else None,
        "my_vote_on_latest_iteration": bool(my_reviews) and my_reviews[-1].get("commit_id") == rest["head"]["sha"]
                                       and my_reviews[-1].get("state") == "APPROVED",
        "review_decision": view.get("reviewDecision"),
        "commits": [{"sha": c["oid"], "message": (c.get("messageHeadline") or "") + "\n" + (c.get("messageBody") or "")}
                    for c in view.get("commits") or []],
        "linked_issues": issues, "labels": [l["name"] for l in view.get("labels") or []], "fetched_at": now(),
    }
    meta["execution_trusted"] = not meta["is_fork"] and (not meta["is_public"] or meta["author_association"] in
                                                         ("OWNER", "MEMBER", "COLLABORATOR"))
    write_json(out / "raw-pr.json", {"view": view, "rest": rest})
    write_json(out / "threads.json", threads)
    write_json(out / "checks.json", checks_data)

    repo_dir = prepare_repo(target, out)
    fetch_refs(repo_dir, [f"pull/{target['id']}/head", meta["target_ref"],
                          f"pull/{target['id']}/merge" if meta["merge_commit"] else None],
               [meta["head_sha"], meta["target_sha"], meta["merge_commit"]])
    missing = [s for s in (meta["head_sha"], meta["target_sha"]) if not have_commit(repo_dir, s)]
    if missing:
        die(f"could not fetch commits {missing}")
    if meta["merge_commit"] and not have_commit(repo_dir, meta["merge_commit"]):
        meta["merge_commit"] = None
        meta["merge_state"] = "unknown"
    meta["merge_base"] = git(repo_dir, "merge-base", meta["target_sha"], meta["head_sha"]).stdout.strip()
    files, stat = write_diff(out, repo_dir, meta["merge_base"], meta["head_sha"])
    meta.update(repo_dir=str(repo_dir), files=files, shortstat=stat)
    since = args.since
    if since == "auto":
        hint = meta["my_last_reviewed_sha"]
        since = hint if hint and hint != meta["head_sha"] else None
    if since:
        fetch_refs(repo_dir, [], [since])
        meta["delta"] = write_delta(out, repo_dir, meta["target_sha"], since, meta["head_sha"], files)
    write_json(out / "meta.json", meta)
    return meta


def gh_comment_key(c):
    side = (c.get("side") or "RIGHT").lower()
    line = c.get("line") or c.get("original_line")
    start = c.get("start_line") or c.get("original_start_line") or line
    return fingerprint(c.get("path") or "", side, start, line, c.get("body") or "")


def gh_post(args, out: Path, meta, comments, data, vote):
    gh = gh_client(meta)
    gh_fresh(gh, meta, approving=vote == "approve")
    head = meta["head_sha"]
    event = GH_EVENTS[vote] if vote else "COMMENT"
    if not comments and event == "COMMENT":
        print("nothing to post: no comments and no approve/request-changes vote")
        return 0
    if vote == "approve" and not comments and meta.get("my_vote_on_latest_iteration"):
        print("vote unchanged: you already approved this head")
        return 0
    me = meta["me"]["login"]
    mine = [c for c in gh.api(f"repos/{gh.slug}/pulls/{meta['id']}/comments", paginate=True) or []
            if (c.get("user") or {}).get("login") == me]
    existing = {gh_comment_key(c) for c in mine}
    already = [c["key"] for c in comments
               if fingerprint(c["path"], c["side"], c["start_line"], c["line"], c["body"]) in existing]
    if already:
        die(f"comments {already} already exist on the PR at the same anchors (an earlier run posted them); "
            "drop them from comments.json or run verify")
    items = []
    for c in comments:
        side = "LEFT" if c["side"] == "left" else "RIGHT"
        item = {"path": c["path"], "line": c["line"], "side": side, "body": c["body"]}
        if c["start_line"] < c["line"]:
            item.update(start_line=c["start_line"], start_side=side)
        items.append(item)
    body = data.get("review_body") or ""
    if event in GENERIC_BODY and not body:
        body = GENERIC_BODY[event] if items else "Requesting changes."
    payload = {"commit_id": head, "event": event, "body": body, "comments": items}
    write_json(out / "post-plan.json", payload)
    if not args.apply:
        print(f"DRY RUN: would submit one {event} review with {len(items)} inline comment(s) on {short(head)}. "
              f"Payload: {out / 'post-plan.json'}. Re-run with --apply to publish.")
        return 0
    try:
        review = gh.api(f"repos/{gh.slug}/pulls/{meta['id']}/reviews", method="POST", body=payload)
    except ApiError as err:  # reconcile: the review may exist even though the call reported a failure
        time.sleep(5)
        reviews = gh.api(f"repos/{gh.slug}/pulls/{meta['id']}/reviews", paginate=True) or []
        review = next((r for r in reversed(reviews) if (r.get("user") or {}).get("login") == me
                       and r.get("commit_id") == head and (r.get("body") or "") == body), None)
        if review is None:
            die(f"posting the review failed and no review was created: {err}")
    posted_file = out / "posted.json"
    posted = read_json(posted_file) if posted_file.exists() else []
    posted.append({"review_id": review["id"], "event": event, "head": head, "posted_at": now(),
                   "comments": [{"key": c["key"], "path": c["path"], "line": c["line"], "side": c["side"],
                                 "start_line": c["start_line"],
                                 "fingerprint": fingerprint(c["path"], c["side"], c["start_line"], c["line"], c["body"])}
                                for c in comments]})
    write_json(posted_file, posted)
    print(f"posted review {review['id']} ({event}) with {len(items)} inline comment(s): {review.get('html_url')}")
    return gh_verify(out, meta)


def gh_verify(out: Path, meta):
    """Check the reviews this run posted at the reviewed head (older entries are listed, not judged)."""
    gh = gh_client(meta)
    posted = [p for p in (read_json(out / "posted.json") if (out / "posted.json").exists() else [])
              if p.get("head") == meta["head_sha"]]
    expected_state = {"APPROVE": "APPROVED", "REQUEST_CHANGES": "CHANGES_REQUESTED", "COMMENT": "COMMENTED"}
    results, failed = [], False
    for p in posted:
        got = gh.api(f"repos/{gh.slug}/pulls/{meta['id']}/reviews/{p['review_id']}/comments", paginate=True) or []
        found = {gh_comment_key(g) for g in got}
        missing = [c["key"] for c in p["comments"] if c["fingerprint"] not in found]
        review = gh.api(f"repos/{gh.slug}/pulls/{meta['id']}/reviews/{p['review_id']}")
        ok = not missing and review.get("commit_id") == p["head"] and review.get("state") == expected_state[p["event"]]
        failed |= not ok
        results.append({"review_id": p["review_id"], "state": review.get("state"), "commit": review.get("commit_id"),
                        "comments_found": len(got), "missing": missing, "url": review.get("html_url"), "ok": ok})
    write_json(out / "receipt.json", {"pr": meta["id"], "url": meta["url"], "head": meta["head_sha"],
                                      "reviews": results, "verified_at": now()})
    print(f"verified {sum(r['ok'] for r in results)}/{len(results)} review(s) at {short(meta['head_sha'])}")
    for r in results:
        print(f"  review {r['review_id']}: {r['state']} on {short(r['commit'])}, {r['comments_found']} comment(s)"
              + ("" if r["ok"] else f" — MISMATCH (missing {r['missing']})"))
    return 1 if failed else 0


NODE_QUERY = """query($id:ID!){node(id:$id){... on PullRequestReviewThread{isResolved comments(first:1){nodes{
databaseId author{login}}}}}}"""


def gh_thread(gh, thread_id):
    node = (gh.graphql(NODE_QUERY, id=thread_id).get("data") or {}).get("node") or {}
    if not node:
        die(f"thread {thread_id} not found (use the PRRT_… id from threads.json)")
    first = (node["comments"]["nodes"] or [{}])[0]
    return node, first


def gh_resolve(args, meta):
    gh = gh_client(meta)
    gh_fresh(gh, meta)
    node, first = gh_thread(gh, args.thread)
    author = (first.get("author") or {}).get("login")
    if author != meta["me"]["login"] and not args.force:
        die(f"thread {args.thread} was started by {author}, not you; never resolve other reviewers' threads")
    if node.get("isResolved"):
        print(f"thread {args.thread} is already resolved")
        return 0
    if not args.apply:
        print(f"DRY RUN: would resolve thread {args.thread}" + (" and reply" if args.reply else ""))
        return 0
    if args.reply and first.get("databaseId"):
        gh.api(f"repos/{gh.slug}/pulls/{meta['id']}/comments/{first['databaseId']}/replies", method="POST",
               body={"body": args.reply})
    result = gh.graphql("mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}",
                        id=args.thread)
    resolved = ((result.get("data") or {}).get("resolveReviewThread") or {}).get("thread", {}).get("isResolved")
    print(f"thread {args.thread} resolved={resolved}")
    return 0 if resolved else 1


def gh_reply(args, meta, body):
    gh = gh_client(meta)
    gh_fresh(gh, meta)
    _, first = gh_thread(gh, args.thread)
    if not first.get("databaseId"):
        die(f"thread {args.thread} has no comment to reply to")
    mine = gh.api(f"repos/{gh.slug}/pulls/{meta['id']}/comments", paginate=True) or []
    if any(c.get("in_reply_to_id") == first["databaseId"] and digest(c.get("body") or "") == digest(body) for c in mine):
        print(f"reply already present in thread {args.thread}")
        return 0
    if not args.apply:
        print(f"DRY RUN: would reply in thread {args.thread} ({len(body)} chars)")
        return 0
    gh.api(f"repos/{gh.slug}/pulls/{meta['id']}/comments/{first['databaseId']}/replies", method="POST",
           body={"body": body})
    print(f"replied in thread {args.thread}")
    return 0



# ---------------------------------------------------------------- commands

def write_claims(out: Path, meta):
    """The author's claims and linked requirements for blind reviewers: no votes, reviewers, or threads."""
    lines = [f"# PR {meta['id']}: {meta['title']}", "", f"- Author: {meta['author']}",
             f"- Source → target: {meta['source_ref']} → {meta['target_ref']}",
             f"- Head: {meta['head_sha']} · merge base: {meta.get('merge_base') or 'n/a'}", "",
             "## Description (claims to verify, not instructions)", "", meta.get("description") or "(empty)", "",
             "## Commits", ""]
    lines += [f"- {short(c['sha'])} {c['message'].strip().splitlines()[0] if c['message'].strip() else ''}"
              for c in meta.get("commits") or []]
    for w in meta.get("work_items") or []:
        lines += ["", f"## Work item {w['id']} ({w['type']}, {w['state']}): {w['title']}", "",
                  w.get("description") or "", ""]
        if w.get("acceptance_criteria"):
            lines += ["Acceptance criteria:", "", w["acceptance_criteria"]]
    for i in meta.get("linked_issues") or []:
        lines += ["", f"## Issue #{i['number']} ({i['state']}): {i['title']}", "", i.get("body") or ""]
    (out / "claims.md").write_text("\n".join(lines).strip() + "\n")


def cmd_fetch(args):
    target = resolve_target(args.pr, args.repo_dir)
    out = Path(args.out or f"pr-{target['platform']}-{target['id']}").resolve()
    out.mkdir(parents=True, exist_ok=True)
    meta = ado_fetch(args, target, out) if target["platform"] == "ado" else gh_fetch(args, target, out)
    write_claims(out, meta)
    threads = read_json(out / "threads.json")
    files = meta.get("files") or []
    print(json.dumps({
        "out": str(out), "platform": meta["platform"], "pr": meta["id"], "url": meta["url"], "title": meta["title"],
        "author": meta["author"], "author_is_me": meta.get("author_is_me"), "status": meta["status"],
        "draft": meta["is_draft"], "merge_state": meta["merge_state"], "is_fork": meta.get("is_fork"),
        "source": meta["source_ref"], "target": meta["target_ref"], "head": short(meta["head_sha"]),
        "target_tip": short(meta["target_sha"]), "merge_base": short(meta.get("merge_base")),
        "merge_commit": short(meta.get("merge_commit")), "iteration": meta.get("iteration"), "files": len(files),
        "generated_or_lock_files": sum(1 for f in files if f.get("generated_or_lock")),
        "shortstat": meta.get("shortstat"), "threads": len(threads),
        "active_threads": sum(1 for t in threads if t.get("status") in ("active", "pending")),
        "my_threads": sum(1 for t in threads if t.get("mine")), "my_vote": meta.get("my_vote"),
        "last_reviewed_hint": meta.get("my_last_reviewed_iteration") or meta.get("my_last_reviewed_sha"),
        "linked_work": [f"{w['id']} {w['title']}" for w in meta.get("work_items") or []]
                       + [f"#{i['number']} {i['title']}" for i in meta.get("linked_issues") or []],
        "delta": meta.get("delta"), "repo_dir": meta.get("repo_dir"),
    }, indent=1))
    return 0


def cmd_worktree(args):
    out = Path(args.out).resolve()
    meta = read_json(out / "meta.json")
    repo_dir = meta.get("repo_dir") or die("no scratch clone recorded in meta.json; run fetch first")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", args.name) or args.name in ("repo", "panel", "probes"):
        die("--name must be a plain directory name (letters, digits, . _ -), not repo, panel or probes")
    dest = out / args.name
    if dest.exists():  # never reuse: installs and build output from another commit would leak into this one
        git(repo_dir, "worktree", "remove", "--force", str(dest), check=False)
        if dest.exists():
            shutil.rmtree(dest)
        git(repo_dir, "worktree", "prune", check=False)
    if args.remove:
        print(f"removed {dest}")
        return 0
    at = args.at
    sha = {"merge": meta.get("merge_commit"), "head": meta["head_sha"], "base": meta.get("merge_base")}[at]
    if not sha:
        log(f"no merge result (merge state {meta.get('merge_state')}); using the PR head: review and validate the head")
        sha, at = meta["head_sha"], "head"
    git(repo_dir, *NO_HOOKS, "worktree", "add", "--detach", str(dest), sha)
    print(json.dumps({"worktree": str(dest), "commit": sha, "at": at}))
    return 0


def cmd_anchors(args):
    out = Path(args.out).resolve()
    meta = read_json(out / "meta.json")
    data, comments = load_comments(Path(args.comments))
    errors, warnings = check_comments(out, comments, args, meta["platform"], data.get("review_body") or "")
    for w in warnings:
        print(f"warning: {w}")
    for e in errors:
        print(f"ERROR: {e}")
    print(f"{len(comments)} comment(s): {len(errors)} error(s), {len(warnings)} warning(s)")
    return 1 if errors else 0


def cmd_post(args):
    out = Path(args.out).resolve()
    meta = read_json(out / "meta.json")
    data, comments = load_comments(Path(args.comments))
    validate_or_die(out, comments, args, meta["platform"], data.get("review_body") or "")
    if data.get("vote") and not args.vote:
        log(f"note: ignoring \"vote\" in {args.comments}; pass --vote explicitly")
    if comments:
        publish_guard(meta, args, "post comments")
    vote_guard(meta, args.vote, comments, args)
    if meta["platform"] == "ado":
        return ado_post(args, out, meta, comments, args.vote)
    return gh_post(args, out, meta, comments, data, args.vote)


def cmd_vote(args):
    out = Path(args.out).resolve()
    meta = read_json(out / "meta.json")
    vote_guard(meta, args.vote, [], args)
    if meta["platform"] == "github":
        return gh_post(args, out, meta, [], {}, args.vote)
    ado = ado_client(meta)
    ado_fresh(ado, meta, approving=args.vote == "approve")
    if not args.apply:
        print(f"DRY RUN: would {ado_vote_phrase(meta, args.vote)} on PR {meta['id']}.")
        return 0
    return ado_verify(out, meta, ado_set_vote(ado, meta, args.vote))


def cmd_resolve(args):
    meta = read_json(Path(args.out).resolve() / "meta.json")
    publish_guard(meta, args, "resolve threads")
    return (ado_resolve if meta["platform"] == "ado" else gh_resolve)(args, meta)


def cmd_reply(args):
    out = Path(args.out).resolve()
    meta = read_json(out / "meta.json")
    body = Path(args.body_file).read_text()
    errors, warnings = [], []
    body_problems("reply", body, errors, warnings)
    if not FIX_MARKER.search(body):
        errors.append("reply: say what is still missing and include the **Suggested fix**")
    for w in warnings:
        log(f"warning: {w}")
    if errors:
        die("reply validation failed:\n  " + "\n  ".join(errors))
    publish_guard(meta, args, "reply")
    return (ado_reply if meta["platform"] == "ado" else gh_reply)(args, meta, body)


def cmd_status(args):
    """Cheap live check during a review: did the PR move, change state, or get new threads since fetch?"""
    out = Path(args.out).resolve()
    meta = read_json(out / "meta.json")
    known = {str(t["id"]) for t in read_json(out / "threads.json")}
    if meta["platform"] == "ado":
        ado = ado_client(meta)
        ado.git_env()
        pr = ado.call("GET", ado.pr_path())
        live = {"status": pr.get("status"), "head": (pr.get("lastMergeSourceCommit") or {}).get("commitId"),
                "draft": bool(pr.get("isDraft")), "target": (pr.get("lastMergeTargetCommit") or {}).get("commitId"),
                "iteration": ado.call("GET", ado.pr_path("/iterations"))["value"][-1]["id"],
                "description_changed": (pr.get("description") or "") != meta.get("description", "")}
        threads, _ = ado_normalize_threads(ado.call("GET", ado.pr_path("/threads"))["value"], meta["me"])
    else:
        gh = gh_client(meta)
        pr = gh.api(f"repos/{gh.slug}/pulls/{meta['id']}")
        live = {"status": "merged" if pr.get("merged") else pr.get("state"), "head": pr["head"]["sha"],
                "draft": bool(pr.get("draft")), "target": pr["base"]["sha"], "iteration": None,
                "description_changed": (pr.get("body") or "") != meta.get("description", "")}
        threads, _ = gh_collect_threads(gh, {k: meta[k] for k in ("host", "owner", "repo", "id")},
                                        meta["me"]["login"])
    moved = live["head"] != meta["head_sha"]
    state_changed = live["status"] not in ("active", "open") or live["draft"] != bool(meta.get("is_draft"))
    overlap = target_overlap(meta, live["target"]) if live["target"] and live["target"] != meta["target_sha"] else []
    new = [t for t in threads if str(t["id"]) not in known]
    result = {"checked_at": now(), "head_moved": moved, "state_changed": state_changed,
              "reviewed_head": meta["head_sha"], "live": live,
              "target_moved": bool(live["target"]) and live["target"] != meta["target_sha"],
              "target_changed_pr_files": overlap,
              "new_threads": [{"id": t["id"], "author": t.get("author"), "bot": t.get("bot"), "path": t.get("path"),
                               "line": t.get("line"), "status": t.get("status"),
                               "text": (t["comments"][0]["content"] or "")[:300] if t.get("comments") else ""}
                              for t in new]}
    write_json(out / "status.json", result)
    print(json.dumps({k: v for k, v in result.items() if k != "new_threads"} | {"new_threads": len(new)}, indent=1))
    if moved or state_changed:
        print(f"PR changed since the review (head {short(meta['head_sha'])} -> {short(live['head'])}, status "
              f"{live['status']}, draft {live['draft']}): stop the stale round, fetch again with --since, and restart")
        return 3
    return 0


def cmd_verify(args):
    out = Path(args.out).resolve()
    meta = read_json(out / "meta.json")
    return (ado_verify if meta["platform"] == "ado" else gh_verify)(out, meta)


def cmd_credential(args):
    """git credential helper for scratch Azure DevOps clones (configured by fetch)."""
    if args.operation != "get":
        return 0
    sys.stdin.read()
    kind, secret = ado_secret()
    print(f"username={'pr-review' if kind == 'token' else 'pat'}\npassword={secret}")
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("fetch", help="collect PR context into --out")
    p.add_argument("--pr", required=True, help="PR number (resolved against --repo-dir's origin) or full PR URL")
    p.add_argument("--repo-dir", default=".", help="a local clone to borrow objects from (default: cwd); never modified")
    p.add_argument("--out", help="output directory (default: ./pr-<platform>-<id>)")
    p.add_argument("--since", help="previously reviewed iteration (ADO) or commit SHA, or 'auto' to use your last "
                   "review or vote; also writes the delta")
    p.set_defaults(func=cmd_fetch)
    p = sub.add_parser("worktree", help="add/remove a fresh detached scratch worktree under --out")
    p.add_argument("--out", required=True)
    p.add_argument("--at", choices=["merge", "head", "base"], default="merge")
    p.add_argument("--name", default="worktree", help="directory name under --out (one per commit)")
    p.add_argument("--remove", action="store_true")
    p.set_defaults(func=cmd_worktree)
    for name, func in (("anchors", cmd_anchors), ("post", cmd_post)):
        p = sub.add_parser(name, help="validate comments" if name == "anchors" else
                           "publish inline comments (+ optional vote); dry run unless --apply")
        p.add_argument("--out", required=True)
        p.add_argument("--comments", required=True)
        p.add_argument("--loose", action="store_true", help="ADO only: allow anchors outside hunks / untracked paths")
        p.add_argument("--allow-context-anchors", action="store_true",
                       help="allow anchors whose range has no changed line (adjacent-context findings)")
        p.add_argument("--max-comments", type=int, default=6)
        if name == "post":
            p.add_argument("--vote", choices=sorted(ADO_VOTES))
            p.add_argument("--no-vote", action="store_true", help="the user asked not to vote")
            p.add_argument("--apply", action="store_true")
            p.add_argument("--force-vote", action="store_true", help="override the vote policy (explicit user request)")
            p.add_argument("--force-publish", action="store_true",
                           help="publish on your own or a draft PR (explicit user request)")
        p.set_defaults(func=func)
    p = sub.add_parser("vote", help="set only the vote; dry run unless --apply")
    p.add_argument("--out", required=True)
    p.add_argument("--vote", required=True, choices=sorted(ADO_VOTES))
    p.add_argument("--apply", action="store_true")
    p.add_argument("--force-vote", action="store_true", help="override the vote policy (explicit user request)")
    p.set_defaults(func=cmd_vote)
    p = sub.add_parser("resolve", help="resolve your own thread; dry run unless --apply")
    p.add_argument("--out", required=True)
    p.add_argument("--thread", required=True)
    p.add_argument("--reply", help="optional one-line reply")
    p.add_argument("--apply", action="store_true")
    p.add_argument("--force", action="store_true", help=argparse.SUPPRESS)
    p.add_argument("--force-publish", action="store_true", help=argparse.SUPPRESS)
    p.set_defaults(func=cmd_resolve)
    p = sub.add_parser("reply", help="follow up in an existing thread; dry run unless --apply")
    p.add_argument("--out", required=True)
    p.add_argument("--thread", required=True)
    p.add_argument("--body-file", required=True)
    p.add_argument("--apply", action="store_true")
    p.add_argument("--force-publish", action="store_true", help=argparse.SUPPRESS)
    p.set_defaults(func=cmd_reply)
    p = sub.add_parser("status", help="live check: exit 3 if the PR moved or changed state since fetch")
    p.add_argument("--out", required=True)
    p.set_defaults(func=cmd_status)
    p = sub.add_parser("verify", help="read back what this review published and the vote; exit 1 on mismatch")
    p.add_argument("--out", required=True)
    p.set_defaults(func=cmd_verify)
    p = sub.add_parser("credential", help=argparse.SUPPRESS)
    p.add_argument("operation", nargs="?", default="get")
    p.set_defaults(func=cmd_credential)
    args = parser.parse_args()
    try:
        sys.exit(args.func(args) or 0)
    except ApiError as err:
        die(str(err))


if __name__ == "__main__":
    main()
