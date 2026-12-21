"""Check storyboard.json before spending time on voice and rendering.

python engine/validate.py <project> [--table]
Errors stop the build; warnings are style advice. --table prints the script for the review checkpoint.
When the project's npm packages are installed, the slides are laid out in Chromium (no images rendered) to check each
beat's step against its slide and to report text that overflows or runs into a banner.
"""
import json
import os
import re
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import ENGINE, SHAPES, architecture, focus_ids, load_storyboard, parse_length, project_dir, read_json, scene_chapter, video  # noqa: E402

# Required content per slide type (warnings when empty) and the fixed step counts of the specialized layouts.
SLIDE_FIELDS = {
    "title": [], "statement": ["text"], "cards": ["title", "cards|items"], "metrics": ["title", "items"],
    "steps": ["title", "items"], "timeline": ["title", "items"], "compare": ["title", "left", "right"], "image": ["title", "src"],
    "problem": ["title", "flow", "stats", "gap", "symptoms", "banner"],
    "solution": ["title", "intent", "reality", "outcomes", "capabilities", "guarantee"],
    "checks": ["title", "left", "right", "operator", "guardrails", "rollup"], "freshness": ["title", "timeline", "facts", "guards"],
}
FIXED_STEPS = {"title": 2, "problem": 5, "solution": 4, "checks": 5, "freshness": 5}
LIMITS = {"cards": 6, "metrics": 4, "steps": 5, "timeline": 6}
BANNED = [r"\bwe\b", r"\bwe're\b", r"\blet's\b", r"\bas you can see\b", r"\bclick here\b", r"\bsimply\b",
          r"\bseamless(ly)?\b", r"\bpowerful\b", r"\brevolutionary\b", r"\bbasically\b"]
WPS = 145 / 60


def box_names(expr):
    if isinstance(expr, str):
        return [expr]
    if isinstance(expr, list) and expr and expr[0] == "u":
        return [n for e in expr[1:] for n in box_names(e)]
    if isinstance(expr, list) and expr and expr[0] == "pad":
        return box_names(expr[1])
    return []


def slide_manifest(project):
    """Exact step counts and layout issues from the slide template itself, or None when Node/Playwright aren't ready."""
    node = shutil.which("node")
    if not node or not os.path.isdir(os.path.join(project, "node_modules", "playwright")):
        return None
    r = subprocess.run([node, os.path.join(ENGINE, "render_slides.mjs"), project, "--manifest"], capture_output=True,
                       text=True, encoding="utf-8", errors="replace", timeout=180)
    try:
        return json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        return {"error": (r.stderr or r.stdout).strip()[:400]}


def main():
    project = project_dir()
    sb = load_storyboard(project)
    errors, warns, notes = [], [], []
    v = video(sb)
    if sb.get("video") and sb.get("product"):
        warns.append("both video and product are set; video is used (product is the legacy name)")
    if v["name"] == "Untitled":
        errors.append("video.name is missing")
    tg = v.get("tagline")
    if isinstance(tg, dict):
        for k in ("intent", "reality"):
            if tg.get(k) and tg[k] not in tg.get("text", ""):
                errors.append(f"video.tagline.{k} '{tg[k]}' is not in the tagline text")
    elif tg is not None and not isinstance(tg, str):
        errors.append("video.tagline must be a string or {text, intent, reality}")
    todo = []

    def find_todo(x, where):
        if isinstance(x, str) and "TODO" in x:
            todo.append(where)
        elif isinstance(x, dict):
            for k, val in x.items():
                find_todo(val, f"{where}.{k}")
        elif isinstance(x, list):
            for i, val in enumerate(x):
                find_todo(val, f"{where}[{i}]")
    find_todo(sb, "storyboard")
    if todo:
        warns.append(f"TODO placeholders left in {len(todo)} fields: {', '.join(t.replace('storyboard.', '') for t in todo[:5])}"
                     + (" …" if len(todo) > 5 else ""))
    meta = read_json(os.path.join(project, "capture", "shots", "meta.json"), default={"shots": {}})
    shots = meta.get("shots", {})
    scenes = sb.get("scenes", [])
    has_slides = any(sc.get("kind") == "slide" for sc in scenes)
    man = slide_manifest(project) if has_slides else {}
    if man is None:
        notes.append("slide steps and layout not checked: run npm install in the project folder")
    elif man.get("error"):
        errors.append(f"the slide template failed: {man['error']}")
        man = None
    elif man:
        if man.get("missingIcons"):
            warns.append(f"unknown icon names (rendered as dots): {', '.join(man['missingIcons'])}")
        for sid, info in man.get("scenes", {}).items():
            warns += [f"slide {sid}: {issue}" for issue in info.get("issues", [])]
    scene_ids, beat_ids, words, rows = set(), set(), 0, []
    prev = None
    for sc in scenes:
        sid, kind = sc.get("id"), sc.get("kind")
        if not sid or sid in scene_ids:
            errors.append(f"scene id '{sid}' is missing or repeated")
        scene_ids.add(sid)
        if kind not in ("slide", "ui", "three"):
            errors.append(f"scene {sid}: kind must be slide, ui or three")
            continue
        if kind == "ui" and not (sc.get("section") or sc.get("chapter")):
            errors.append(f"scene {sid}: a ui scene needs a section (its chapter defaults to video.uiLabel)")
        elif kind != "ui" and not sc.get("chapter"):
            errors.append(f"scene {sid}: chapter is missing")
        sl = sc.get("slide") or {}
        stype = sl.get("type") if kind == "slide" else None
        max_step = None
        if kind == "slide":
            if stype not in SLIDE_FIELDS:
                errors.append(f"scene {sid}: slide.type must be one of {', '.join(SLIDE_FIELDS)}")
            else:
                for k in SLIDE_FIELDS[stype]:
                    if not any(sl.get(x) for x in k.split("|")):
                        warns.append(f"scene {sid}: slide.{k} is empty")
                items = sl.get("items") or sl.get("cards") or []
                if stype in LIMITS and len(items) > LIMITS[stype]:
                    warns.append(f"scene {sid}: {len(items)} items on a {stype} slide (at most {LIMITS[stype]} stay readable)")
                if stype == "image" and sl.get("src") and not re.match(r"^(https?|data):", sl["src"]) \
                        and not os.path.isfile(os.path.join(project, sl["src"])):
                    errors.append(f"scene {sid}: image {sl['src']} is not in the project folder")
            max_step = (man or {}).get("scenes", {}).get(sid, {}).get("steps") or FIXED_STEPS.get(stype)
        arch = architecture(sc) if kind == "three" else None
        if arch:
            st = arch["stations"]
            ids = {s["id"] for s in st}
            if not 2 <= len(st) <= 6:
                warns.append(f"scene {sid}: {len(st)} stations (2 to 6 read well)")
            if len(ids) != len(st):
                errors.append(f"scene {sid}: station ids must be unique")
            for s in st:
                raw = next((x for x in (sc.get("architecture") or {}).get("stations", []) if x.get("id") == s["id"]), {})
                if raw.get("shape") and raw["shape"] not in SHAPES:
                    warns.append(f"scene {sid}: station {s['id']} shape '{raw['shape']}' is unknown (drawn as box); shapes: {', '.join(SHAPES)}")
                if len(raw.get("items") or []) > 4:
                    warns.append(f"scene {sid}: station {s['id']} has more than 4 items; only 4 are drawn")
            if sum(len(s["items"]) for s in st) > 12:
                warns.append(f"scene {sid}: more than 12 labeled items crowd the scene")
            for sg in arch["signals"]:
                if sg["from"] not in ids or sg["to"] not in ids:
                    errors.append(f"scene {sid}: signal {sg['from']} → {sg['to']} names an unknown station")
        if not sc.get("beats"):
            errors.append(f"scene {sid}: no beats")
        for i, b in enumerate(sc.get("beats", [])):
            bid, text = b.get("id"), (b.get("text") or "").strip()
            if not bid or bid in beat_ids:
                errors.append(f"beat id '{bid}' is missing or repeated")
            beat_ids.add(bid)
            n = len(text.split())
            words += n
            if not text:
                errors.append(f"beat {bid}: no narration")
            elif n > 25:
                errors.append(f"beat {bid}: {n} words; split it (house limit 20)")
            elif n > 20:
                warns.append(f"beat {bid}: {n} words (house limit 20)")
            for pat in BANNED:
                if re.search(pat, text, re.I):
                    warns.append(f"beat {bid}: avoid '{re.search(pat, text, re.I).group(0)}'")
            if re.search(r"\bI\b", text) or "?" in text:
                warns.append(f"beat {bid}: no first person or questions to the viewer")
            if re.search(r"(?<![\w.,%$])[1-9](?![\w.,%:])", text):
                warns.append(f"beat {bid}: write small counts and time spans in words")
            shown = ""
            if kind == "slide":
                stp = b.get("step")
                if not isinstance(stp, int) or stp < 1:
                    errors.append(f"beat {bid}: step must be a positive integer")
                elif max_step and stp > max_step:
                    errors.append(f"beat {bid}: step {stp} is past the {stype} slide's last step ({max_step})")
                shown = f"{stype} slide, step {stp}"
            elif kind == "three":
                f = focus_ids(b.get("focus"), arch)
                bad = [x for x in f if x != "wide" and x not in {s["id"] for s in arch["stations"]}]
                if bad or not f:
                    errors.append(f"beat {bid}: focus must be \"wide\" or station ids ({', '.join(s['id'] for s in arch['stations'])})")
                if i == 0 and f != ["wide"]:
                    warns.append(f"beat {bid}: the first 3D beat reads best as the wide view")
                shown = "3D: " + " + ".join(f)
            else:
                for k in ("shot", "label"):
                    if not b.get(k):
                        errors.append(f"beat {bid}: {k} is missing")
                cam = b.get("cam")
                if cam is None and not b.get("hl"):
                    errors.append(f"beat {bid}: needs cam or hl (the camera frames the highlights when cam is omitted)")
                elif isinstance(cam, list):
                    if len(cam) != 3:
                        errors.append(f"beat {bid}: cam must be [x, y, width], a box name, or {{box, width, pad}}")
                    elif not 900 <= cam[2] <= 1600:
                        warns.append(f"beat {bid}: camera width {cam[2]} (house range 1100–1600)")
                elif cam is not None and not isinstance(cam, (str, dict)):
                    errors.append(f"beat {bid}: cam must be [x, y, width], a box name, or {{box, width, pad}}")
                if len(b.get("hl") or []) > 3:
                    warns.append(f"beat {bid}: more than three highlights split attention")
                if len([w for w in (b.get("label") or "").split() if w != "·"]) > 8:
                    warns.append(f"beat {bid}: label over 8 words")
                if b.get("click") and (prev is None or prev["kind"] != "ui"):
                    errors.append(f"beat {bid}: a click needs a previous screen beat")
                if shots:
                    if b.get("shot") not in shots:
                        errors.append(f"beat {bid}: shot '{b.get('shot')}' is not in capture/shots/meta.json")
                    else:
                        have = shots[b["shot"]].get("boxes", {})
                        cam_box = cam if isinstance(cam, str) else (cam.get("box") if isinstance(cam, dict) else None)
                        for name in [n for h in (b.get("hl") or []) + ([cam_box] if cam_box else []) for n in box_names(h)]:
                            if not have.get(name):
                                errors.append(f"beat {bid}: box '{name}' is not in shot '{b['shot']}'")
                    if b.get("click") and prev and prev.get("shot") in shots and not shots[prev["shot"]]["boxes"].get(b["click"]):
                        errors.append(f"beat {bid}: click target '{b['click']}' is not in shot '{prev['shot']}'")
                shown = f"{b.get('shot')} · {b.get('label', '')}"
            rows.append((sid, bid, text, shown, n / WPS))
            prev = {"kind": kind, "shot": b.get("shot")}
    if not shots and any(sc.get("kind") == "ui" for sc in scenes):
        notes.append("screen shots and boxes not checked yet: run node capture/capture.mjs")
    max_len = parse_length(v.get("maxLength"), 300.0)
    est = sum(r[4] for r in rows) / 0.82
    budget = 118 * max_len / 60
    if est > max_len * 1.03:
        warns.append(f"about {est / 60:.1f} min for a {max_len / 60:.1f}-minute target ({words} words, budget about {budget:.0f}); cut whole scenes first")
    if "--table" in sys.argv:
        print("| Chapter | Beat | Narration | On screen | Est. s |\n|---|---|---|---|---|")
        last = None
        for sid, bid, text, shown, sec in rows:
            sc = next(x for x in scenes if x.get("id") == sid)
            ch = scene_chapter(sc, v)
            print(f"| {ch if ch != last else ''} | {bid} | {text} | {shown} | {sec:.1f} |")
            last = ch
        print(f"\n{len(rows)} beats, {words} words, about {est / 60:.1f} min with transitions (target at most {max_len / 60:.1f} min)")
    for n in notes:
        print("note:", n)
    for w in warns:
        print("warning:", w)
    for e in errors:
        print("ERROR:", e)
    print(f"validate: {len(errors)} errors, {len(warns)} warnings, {len(rows)} beats, {words} words")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
