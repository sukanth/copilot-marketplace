# Platform mechanics

All PR I/O goes through `scripts/pr.py` (standard-library Python). Every write is a dry run until `--apply`,
and every write first re-checks that the PR is still open at the reviewed head.

## Commands

```bash
PR=<skill>/scripts/pr.py
RUN=<session folder>/files/pr-review/<platform>-<id>        # one run directory per PR

python3 $PR fetch    --pr <id|url> [--repo-dir <local clone>] --out $RUN [--since auto|<iteration>|<sha>]
python3 $PR worktree --out $RUN [--at merge|head|base] --name m-<short head>   # add --remove to delete
python3 $PR status   --out $RUN                                                # exit 3: the PR moved
python3 $PR anchors  --out $RUN --comments $RUN/comments.json
python3 $PR post     --out $RUN --comments $RUN/comments.json [--vote approve|wait|reject | --no-vote] [--apply]
python3 $PR vote     --out $RUN --vote approve [--apply]
python3 $PR reply    --out $RUN --thread <id> --body-file <file> [--apply]
python3 $PR resolve  --out $RUN --thread <id> [--reply "Verified in iteration 5."] [--apply]
python3 $PR verify   --out $RUN
bash <skill>/scripts/wait_for_files.sh $GEN 'r1-P*.md' <N> 1500 400 $GEN/brief-r1.md
```

`fetch` writes `meta.json` (normalized metadata, `merge_state`, `is_fork`, `execution_trusted`, files, SHAs,
iteration, your vote, whether you voted on the latest iteration, and a last-reviewed hint from your threads and
votes), `claims.md` (title, description, commits and linked work, for blind reviewers),
`diff.patch` (merge base → head), `threads.json` (status, path, line, side, author, bot, mine), `checks.json`
(statuses and policies, or check runs), `changes.json` (ADO change-tracking IDs for the iteration), raw API
payloads, and with `--since` also `delta-files.json` plus `delta.patch` or `delta.rangediff`. `--since auto`
uses your last review thread or vote, and produces no delta when you haven't reviewed an earlier iteration. It
exits non-zero if a previously reviewed commit is gone, instead of producing an empty delta.

`status` is a cheap live check for use during a review: it compares the PR's head, state, draft flag, target and
description with `meta.json`, lists threads that appeared since `fetch` (in `status.json`), and exits 3 when the
head or state changed, so the coordinator can stop a stale round.

Omit `--vote` to leave the current vote unchanged; `reset` explicitly clears an Azure DevOps vote. The script
enforces the vote policy: no vote on drafts or your own PR, no approval with comments or after the target branch
changed files this PR touches since the review, no `wait`/`reject` without a blocking comment, blocking comments
need `--vote wait` or an explicit `--no-vote`, `suggestions` (ADO +5) and GitHub `reset` are refused. Merge
conflicts do not block approval. `--force-vote` and `--force-publish` exist only for explicit user requests.

`comments.json`:

```json
{"comments": [{"key": "C1", "path": "src/a.ts", "start_line": 40, "line": 42, "side": "right",
               "severity": "blocking", "body": "markdown"}],
 "review_body": ""}
```

`side` is `right` (post-image, the default) or `left` (pre-image, for findings about removed code). Line
numbers are head (right) or merge-base (left) line numbers.

`anchors` and `post` reject: anchors outside a diff hunk, ranges without a changed line (unless
`--allow-context-anchors`), more than 6 comments (unless `--max-comments`), a missing **Suggested fix** section
or suggestion block, model names in a body, secret-looking text, malformed or masked suggestion blocks, and (ADO)
paths without a change-tracking ID (unless `--loose`). They warn on review-process words such as "panel" or
"consensus", fixes without a code block, and very long bodies. `post` also refuses when the iteration changed,
skips comments already on the server (it compares content digests), never retries a POST blindly (it
reconciles with the server first), and records `posted.json` atomically after every thread.

`post`, `vote` and `verify` read back what this review wrote at the reviewed head (anchor path, lines, content,
change tracking, review state, expected vote) into `receipt.json` and exit 1 on any mismatch. Entries from
earlier heads are not judged.

`resolve` acts only on threads you started and that are still open; it reads the result back. `reply` adds a
follow-up to any existing thread (for an incomplete fix) without changing its status; the body must contain a
**Suggested fix**. Neither runs on a draft or your own PR without `--force-publish`.

## Repository access

- `fetch` makes a scratch clone at `$RUN/repo`. With `--repo-dir` (or a matching current directory) it borrows
  objects from that clone through read-only alternates, so it is fast; otherwise it makes a blobless clone. The
  user's clones and checkouts are never written to: no fetches, refs, worktrees or config changes.
- The scratch clone has `core.hooksPath=/dev/null`, and `worktree` passes the same setting, because a PR can point
  hooks at files it controls. For Azure DevOps it also has a credential helper (`pr.py credential`) that resolves
  a fresh token the same way the script does (`ADO_TOKEN`/`ADO_PAT`, then `az` with tenant fallback; nothing
  stored on disk), so later lazy blob fetches and checkouts work in agent shells. A run directory's `repo` is
  reused only if it is a clone of the same repository.
- Do all execution (installs, builds, tests, probes, fix verification) in scratch worktrees under `$RUN`, never in
  the reviewers' checkout. Use separate worktrees per purpose and commit (`m-<head>` for reviewers, `v-<head>` for
  validation, `--at base --name base`, `--at head --name fix`), each with its own install; `worktree` always
  recreates the directory, so nothing from another commit leaks in. Remove them when done.
- Installing, building and testing a PR executes the author's code with your credentials. Do it only when
  `execution_trusted` is true (Azure DevOps: not from a fork; GitHub: not from a fork, and the repository is
  private or the author is an owner, member or collaborator). Otherwise rely on CI and static reading.
- Read governing guidance from the **target** branch (`git -C $RUN/repo show <target_sha>:<path>`, exported to
  `$GEN/guidance-target/`), so a PR cannot weaken the rules it is judged by. Guidance files the PR edits are
  reviewed as part of the diff.

## Azure DevOps

- Auth: `az account get-access-token --resource 499b84ac-1321-427f-aa17-267ca6975798` (the script retries with
  the Microsoft tenant), or `ADO_TOKEN` / `ADO_PAT`. Git over HTTPS uses the same token through
  `http.extraheader`, because the credential manager cannot prompt in agent shells.
- The ADO MCP tools (`ado-repo_pull_request*`) are a fallback for reads; WIQL through MCP can time out, REST
  does not.
- `fetch` waits for Azure DevOps to finish computing the merge (`mergeStatus` queued) and records `merge_state`
  (`clean`, `conflicts`, or another status); without a clean merge result, `worktree` falls back to the head.
  `checks.json` keeps the latest status per context with its
  iteration, plus policy evaluations; query builds directly (`_apis/build/builds/<id>`) for live detail.
- Threads anchor with `threadContext` (`/path`, `rightFileStart`/`rightFileEnd` or the `left…` pair, line and
  offset) plus `pullRequestThreadContext` (`changeTrackingId` from the iteration's changes, iteration context
  1 → latest), which is what the "All changes" view creates. The end offset is the anchored line's length + 1;
  Azure DevOps applies suggestion blocks to exactly that range.
- Thread status: active, fixed, wontFix, closed, byDesign, pending (1–6). Bot threads (no `@` in the author's
  unique name), for example Agency Review, are often posted `closed` when muted below a severity; treat them as
  already raised but verify their claims before relying on them.
- An active thread usually blocks completion under the "Comment requirements" policy, so every posted thread
  must be worth resolving.
- Votes: 10 approve, 5 approve with suggestions, 0 none, −5 waiting for author, −10 reject. If the PR has
  auto-complete set, a −5 vote is what stops it; post blocking findings promptly. Re-approval on a new iteration
  sends `isReapprove: true` so it counts when policy requires sign-off on the latest iteration; an identical vote
  already cast after the latest iteration is left alone.

## GitHub (github.com and GitHub Enterprise such as msft.ghe.com)

- Auth: `gh`. With several accounts, export the account that can access the repository before running the
  script (in the Copilot app: `GH_HOST=<host> GH_TOKEN=$COPILOT_GH_ACCOUNT_<…>`). The scratch clone uses
  `gh auth git-credential` for its host.
- `fetch` polls until GitHub finishes computing mergeability (`mergeable` is null at first) and records
  `merge_state`, `head_repo`, `is_fork`, `is_public` and `author_association`.
- One review per run: `POST /repos/{o}/{r}/pulls/{n}/reviews` with `commit_id`, `event`, `body`, and `comments[]`
  (`path`, `line`, `side` RIGHT or LEFT, optional `start_line`/`start_side`). Every anchored line must be inside
  a diff hunk, and a multi-line range must stay within one hunk.
- `event`: APPROVE, REQUEST_CHANGES or COMMENT. GitHub requires a body for COMMENT and REQUEST_CHANGES; the
  script uses one neutral line ("See the inline comments."). You cannot approve or request changes on your own
  PR, and the script refuses rather than silently downgrading.
- Resolve a thread with the GraphQL `resolveReviewThread` mutation (`resolve` does this after checking you
  started the thread). Thread IDs are the `PRRT_…` node IDs in `threads.json`.
