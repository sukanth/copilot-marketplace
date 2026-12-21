"""Create a demo-video project folder.

python <skill>/scripts/new_project.py <folder> [--name "Name"] [--example NAME] [--update-engine]

Copies the engine (scripts, slide template, 3D scene, fonts) and starter files into <folder>, so each project is
self-contained and rebuilds the same way on Windows, macOS and Linux.
  --name           the video's subject, put in the starter storyboard
  --example NAME   start from a bundled example (spendlens: product walkthrough; uploader: feature update)
  --update-engine  refresh only engine/ in an existing project; its content is left alone
"""
import json
import os
import shutil
import sys

SKILL = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NEXT = """
Next steps (run inside {folder}):
  npm install
  npx playwright install chromium
  python engine/preflight.py .
Then write brief.md, facts.md, storyboard.json and capture/capture.mjs, and build with: python engine/build.py .
"""


def copy_tree(src, dst):
    for root, _, files in os.walk(src):
        rel = os.path.relpath(root, src)
        if "__pycache__" in rel.split(os.sep):
            continue
        os.makedirs(os.path.join(dst, rel), exist_ok=True)
        for f in files:
            if f in (".DS_Store",) or f.endswith(".pyc"):
                continue
            target = os.path.join(dst, rel, f)
            if f == "gitignore" and rel == ".":
                target = os.path.join(dst, ".gitignore")
            shutil.copy2(os.path.join(root, f), target)


def main():
    args = sys.argv[1:]
    if not args or args[0].startswith("-"):
        sys.exit(__doc__)
    folder = os.path.abspath(args[0])
    opt = lambda n: args[args.index(n) + 1] if n in args else None  # noqa: E731
    engine_dst = os.path.join(folder, "engine")
    if "--update-engine" in args:
        if not os.path.isfile(os.path.join(folder, "storyboard.json")):
            sys.exit(f"{folder} is not a demo-video project (no storyboard.json).")
        shutil.rmtree(engine_dst, ignore_errors=True)
        copy_tree(os.path.join(SKILL, "engine"), engine_dst)
        print(f"engine refreshed in {folder}")
        return
    if os.path.isdir(folder) and os.listdir(folder):
        sys.exit(f"{folder} is not empty. Choose a new folder, or use --update-engine for an existing project.")
    os.makedirs(folder, exist_ok=True)
    copy_tree(os.path.join(SKILL, "engine"), engine_dst)
    copy_tree(os.path.join(SKILL, "templates"), folder)
    example = opt("--example")
    if example:
        src = os.path.join(SKILL, "examples", example)
        if not os.path.isdir(src):
            sys.exit(f"Unknown example '{example}'. Available: {', '.join(sorted(os.listdir(os.path.join(SKILL, 'examples'))))}")
        copy_tree(src, folder)
    if opt("--name"):
        path = os.path.join(folder, "storyboard.json")
        with open(path, encoding="utf-8") as f:
            sb = json.load(f)
        sb.setdefault("product" if "product" in sb else "video", {})["name"] = opt("--name")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(sb, f, indent=2, ensure_ascii=False)
    for d in ("capture/shots", "slides/png", "three", "audio", "out"):
        os.makedirs(os.path.join(folder, d), exist_ok=True)
    print(f"created {folder}" + (f" from example '{example}'" if example else ""))
    print(NEXT.format(folder=folder))


if __name__ == "__main__":
    main()
