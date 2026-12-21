"""Check the toolchain before a build: python engine/preflight.py <project>

Fails on what blocks a build (Python packages, FFmpeg, Node, Playwright's Chromium with WebGL2, project packages,
fonts) and warns about the speech service, which only the final narration needs.
"""
import importlib
import json
import os
import re
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import ENGINE, project_dir  # noqa: E402

ROWS = []


def check(name, status, detail):
    ROWS.append((status, name, detail))


def version(cmd):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=60).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def main():
    project = project_dir()
    ok = sys.version_info >= (3, 10)
    check("Python", "OK" if ok else "FAIL", f"{sys.version.split()[0]} (3.10 or later)")
    for mod in ("PIL", "numpy"):
        try:
            m = importlib.import_module(mod)
            check(mod, "OK", getattr(m, "__version__", "installed"))
        except ImportError:
            check(mod, "FAIL", f"python -m pip install {'pillow' if mod == 'PIL' else mod}")
    for exe in ("ffmpeg", "ffprobe"):
        path = shutil.which(exe)
        line = version([path, "-version"]).splitlines()[0] if path else ""
        m = re.search(r"version\s+n?(\d+)", line)
        if not path:
            check(exe, "FAIL", "install FFmpeg 6 or later and put it on PATH")
        else:
            check(exe, "OK" if m and int(m.group(1)) >= 6 else "WARN", line[:60] or "unknown version")
    node = shutil.which("node")
    nv = version([node, "--version"]) if node else ""
    m = re.match(r"v(\d+)", nv)
    check("Node.js", "OK" if m and int(m.group(1)) >= 18 else "FAIL", nv or "install Node.js 18 or later")
    for pkg in ("playwright", "three"):
        present = os.path.isdir(os.path.join(project, "node_modules", pkg))
        check(f"npm package {pkg}", "OK" if present else "FAIL", "installed" if present else "run npm install in the project folder")
    if node and os.path.isdir(os.path.join(project, "node_modules", "playwright")):
        r = subprocess.run([node, os.path.join(ENGINE, "browser_check.mjs")], capture_output=True, text=True, cwd=project, timeout=180)
        try:
            info = json.loads(r.stdout.strip().splitlines()[-1])
            check("Chromium + WebGL2", "OK" if info.get("webgl2") else "FAIL", f"Chromium {info.get('chromium')}, WebGL2: {info.get('webgl2')}")
        except (ValueError, IndexError):
            check("Chromium + WebGL2", "FAIL", "run npx playwright install chromium" + (f" ({r.stderr.strip()[:120]})" if r.stderr else ""))
    fonts = ["InterVariable.ttf", "Inter-SemiBold.ttf", "JetBrainsMono-Variable.ttf"]
    missing = [f for f in fonts if not os.path.isfile(os.path.join(ENGINE, "fonts", f))]
    check("Bundled fonts", "FAIL" if missing else "OK", f"missing {missing}" if missing else "Inter, JetBrains Mono")
    if os.environ.get("SPEECH_KEY") and (os.environ.get("SPEECH_ENDPOINT") or os.environ.get("SPEECH_REGION")):
        check("Speech service", "OK", "key from SPEECH_KEY")
    elif os.environ.get("SPEECH_ENDPOINT"):
        az = shutil.which("az")
        check("Speech service", "OK" if az else "WARN", "Entra ID token from the Azure CLI" if az else "install the Azure CLI and sign in, or set SPEECH_KEY")
    else:
        check("Speech service", "WARN", "set SPEECH_ENDPOINT (or SPEECH_REGION with SPEECH_KEY); drafts can use --placeholder")
    for status, name, detail in ROWS:
        print(f"{status:4s}  {name}: {detail}")
    sys.exit(1 if any(s == "FAIL" for s, _, _ in ROWS) else 0)


if __name__ == "__main__":
    main()
