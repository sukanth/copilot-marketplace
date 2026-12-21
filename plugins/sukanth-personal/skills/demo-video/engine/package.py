"""Package the rendered video: a share copy under the size limit, the narration script, a thumbnail and a 3D still.

python engine/package.py <project> [--share-mib 64]
"""
import glob
import os
import re
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import render as R  # noqa: E402  (loads the project and its timeline)
from common import scene_chapter, tool  # noqa: E402
from PIL import Image  # noqa: E402


def mmss(t):
    return f"{int(t // 60)}:{int(t % 60):02d}"


def duration(path):
    out = subprocess.check_output([tool("ffprobe"), "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", path], text=True)
    return float(out.strip())


def share_copy(master, mib):
    dst = master[:-4] + "-share.mp4"
    if os.path.getsize(master) <= mib * 1048576:
        shutil.copy(master, dst)
        print(f"share copy: {os.path.basename(dst)}, the master already fits in {mib:.0f} MiB")
        return
    vk = max(600, int(0.9 * mib * 8388.608 / duration(master)) - 128)
    log = os.path.join(R.OUT, "share2pass")
    ff = tool("ffmpeg")
    enc = ["-c:v", "libx264", "-preset", "medium", "-b:v", f"{vk}k", "-pix_fmt", "yuv420p", "-passlogfile", log]
    subprocess.run([ff, "-hide_banner", "-loglevel", "error", "-y", "-i", master, "-map", "0:v", *enc, "-pass", "1",
                    "-an", "-sn", "-dn", "-f", "mp4", os.devnull], check=True)
    subprocess.run([ff, "-hide_banner", "-loglevel", "error", "-y", "-i", master, "-map", "0:v", "-map", "0:a", "-map", "0:s?",
                    "-map_metadata", "0", "-map_chapters", "0", *enc, "-pass", "2", "-c:a", "aac", "-b:a", "128k", "-c:s", "copy",
                    "-movflags", "+faststart", dst], check=True)
    for f in glob.glob(log + "*"):
        os.remove(f)
    size = os.path.getsize(dst) / 1048576
    print(f"share copy: {os.path.basename(dst)}, {size:.1f} MiB at {vk} kb/s")
    if size > mib:
        print(f"warning: the share copy is over {mib} MiB; rerun with a lower --share-mib")


def script_md(base):
    P, meta = R.VIDEO, R.META
    voice = R.SB.get("voice", {}).get("name", "en-US-AndrewMultilingualNeural")
    lines = [f"# {P['name']}: {P['kind'].lower()} (narration script)", "",
             f"Runtime {mmss(round(R.TOTAL))} · 1920×1080 · narration by Azure AI Speech ({voice})."]
    if P.get("environment") and meta.get("shots"):
        when = f", captured {meta['capturedAt'][:10]}" if meta.get("capturedAt") else ""
        snap = f" (snapshot {meta['snapshot']})" if meta.get("snapshot") else ""
        lines.append(f"Live data: {P['environment']}{when}{snap}.")
    current = None
    for e in R.BEATS:
        sc = e["scene"]
        title = scene_chapter(sc, P)
        if title != current:
            lines += ["", f"## {mmss(sc['t0'])} · {title}", ""]
            current = title
        lines.append(f"- **{mmss(e['audio_at'])}** {e['text']}")
    path = os.path.join(R.OUT, f"{base}-script.md")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print("script:", os.path.basename(path))


def thumbnail(base):
    """The title slide's last step (its agenda), else the first slide, else the first beat's frame."""
    slides = [s for s in R.SCENES if s["kind"] == "slide"]
    sc = next((s for s in slides if (s.get("slide") or {}).get("type") == "title"), slides[0] if slides else None)
    pngs = glob.glob(os.path.join(R.SLIDES, f"{sc['id']}_*.png")) if sc else []
    dst = os.path.join(R.OUT, f"{base}-thumbnail.png")
    if pngs:
        last = max(pngs, key=lambda p: int(re.search(r"_(\d+)\.png$", p).group(1)))
        Image.open(last).convert("RGB").resize((1920, 1080), Image.LANCZOS).save(dst)
    else:
        R.frame_at(R.BEATS[0]["audio_at"] + 1.0)[1].save(dst)
    print("thumbnail:", f"{base}-thumbnail.png")


def still_3d(base):
    sc = next((s for s in R.SCENES if s["kind"] == "three"), None)
    frames = sorted(glob.glob(os.path.join(R.THREE, "frames", sc["id"], "f*.png"))) if sc else []
    if frames:
        shutil.copy(frames[min(len(frames) - 1, int(3.5 * R.FPS))], os.path.join(R.OUT, f"{base}-3d.png"))
        print("3D still:", f"{base}-3d.png")


def main():
    args = sys.argv[1:]
    mib = float(args[args.index("--share-mib") + 1]) if "--share-mib" in args else 64.0
    master = os.path.join(R.OUT, R.NAME + ".mp4")
    if not os.path.exists(master):
        sys.exit(f"{master} not found: run python engine/render.py <project> first.")
    base = R.NAME
    share_copy(master, mib)
    script_md(base)
    thumbnail(base)
    still_3d(base)


if __name__ == "__main__":
    main()
