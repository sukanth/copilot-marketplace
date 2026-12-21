"""Build the whole video with one command, in this order:
validate → voice → slides → cues → three → render → package → qa

python engine/build.py <project> [--placeholder | --draft-voice] [--no-stt] [--from STEP] [--only STEP]
                                 [--stills beats|scenes|t1,t2,... | --preview]
  --placeholder  silent draft narration, timed from the word count (nothing leaves the machine)
  --draft-voice  draft narration in the operating system's own voice (nothing leaves the machine)
  --stills       review stills instead of the full render: every beat with contact sheets (beats), one per scene
                 (scenes), or at those seconds; 3D stills render on demand
  --preview      a fast full-length draft, out/preview.mp4, without packaging or QA
Without a draft flag, narration uses Azure AI Speech (the house voice). Slides and 3D frames are skipped when their
inputs have not changed since the last build.
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import ENGINE, load_storyboard, project_dir, read_json, tool  # noqa: E402

STEPS = ["validate", "voice", "slides", "cues", "three", "render", "package", "qa"]


def digest(*parts):
    h = hashlib.sha1()
    for p in parts:
        if isinstance(p, str) and os.path.isfile(p):
            with open(p, "rb") as f:
                h.update(f.read())
        else:
            h.update(json.dumps(p, sort_keys=True).encode())
    return h.hexdigest()


def fresh(folder, key):
    path = os.path.join(folder, ".stamp")
    return os.path.isfile(path) and open(path).read().strip() == key


def stamp(folder, key):
    os.makedirs(folder, exist_ok=True)
    with open(os.path.join(folder, ".stamp"), "w") as f:
        f.write(key)


def main():
    project = project_dir()
    args = sys.argv[1:]
    opt = lambda name: args[args.index(name) + 1] if name in args else None  # noqa: E731
    py, node = sys.executable, tool("node", "Install Node.js 18 or later.")
    E = lambda name: os.path.join(ENGINE, name)  # noqa: E731
    stills, preview = opt("--stills"), "--preview" in args
    steps = STEPS[STEPS.index(opt("--from")):] if opt("--from") in STEPS else STEPS
    if opt("--only"):
        steps = [opt("--only")]
    if stills:
        steps = [s for s in steps if s not in ("three", "package", "qa")]
    if preview:
        steps = [s for s in steps if s not in ("package", "qa")]
    unknown = [s for s in steps if s not in STEPS]
    if unknown:
        sys.exit(f"unknown step {unknown}; steps are {', '.join(STEPS)}")
    sb = load_storyboard(project)
    three_ids = [sc["id"] for sc in sb["scenes"] if sc["kind"] == "three"]
    for step in steps:
        started, after = time.time(), None
        if step == "validate":
            cmd = [py, E("validate.py"), project]
        elif step == "voice":
            cmd = [py, E("tts.py"), project] + [a for a in ("--placeholder", "--draft-voice", "--no-stt") if a in args]
        elif step == "slides":
            folder = os.path.join(project, "slides", "png")
            slides = [sc for sc in sb["scenes"] if sc["kind"] == "slide"]
            images = [os.path.join(project, (sc.get("slide") or {}).get("src", "")) for sc in slides
                      if (sc.get("slide") or {}).get("type") == "image" and not re.match(r"^(https?|data):", (sc.get("slide") or {}).get("src", ""))]
            key = digest(slides, sb.get("video"), sb.get("product"), E("slides.html"), *images)
            if fresh(folder, key):
                print("── slides: unchanged, skipped")
                continue
            cmd, after = [node, E("render_slides.mjs"), project], (folder, key)
        elif step == "cues":
            cmd = [py, E("render.py"), project, "--cues"]
        elif step == "three":
            if not three_ids:
                continue
            folder = os.path.join(project, "three", "frames")
            key = digest(*[os.path.join(project, "three", f"{i}.json") for i in three_ids], E(os.path.join("three", "arch.js")), E(os.path.join("three", "arch.html")))
            if fresh(folder, key) and all(os.path.isdir(os.path.join(folder, i)) for i in three_ids):
                print("── three: unchanged, skipped")
                continue
            cmd, after = [node, E("render_three.mjs"), project], (folder, key)
        elif step == "render":
            cmd = [py, E("render.py"), project] + (["--stills", stills] if stills else ["--preview"] if preview else [])
        elif step == "package":
            cmd = [py, E("package.py"), project]
        else:
            manifest = read_json(os.path.join(project, "audio", "manifest.json"), default={})
            draft = any(v.get("placeholder") for v in manifest.values())
            cmd = [py, E("qa.py"), project] + (["--draft"] if draft else [])
        print(f"── {step}", flush=True)
        result = subprocess.run(cmd, env={**os.environ, "PYTHONUNBUFFERED": "1", "PWV_PROJECT": project})
        if result.returncode != 0:
            sys.exit(f"build stopped at '{step}' (exit {result.returncode}). Fix it, then rerun with --from {step}.")
        if after:
            stamp(*after)
        print(f"   {step} done in {time.time() - started:.0f} s", flush=True)
    if stills:
        print("review stills are in out/stills/")
    elif preview:
        print("draft video: out/preview.mp4")


if __name__ == "__main__":
    main()
