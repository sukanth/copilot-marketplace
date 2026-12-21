"""Quality gates for the rendered video. Writes out/qa-report.md and contact sheets; exits 1 when a gate fails.

python engine/qa.py <project> [--draft] [--no-contact]
--draft skips the gates that need final narration (placeholder audio, loudness, narration timing).
Contact sheets (out/qa/beats-NN.png) show every beat at its narration time, for the visual review.
"""
import json
import os
import re
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import render as R  # noqa: E402  (loads the project and its timeline)
from common import parse_length, tool  # noqa: E402
import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402

RESULTS = []


def gate(name, ok, detail, skip=False):
    RESULTS.append((name, "SKIP" if skip else ("PASS" if ok else "FAIL"), detail))


def run(cmd):
    return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")


def probe(path):
    return json.loads(run([tool("ffprobe"), "-v", "error", "-show_streams", "-show_format", "-show_chapters", "-of", "json", path]).stdout)


def ssim(a, b, t0, length=10.0):
    out = run([tool("ffmpeg"), "-hide_banner", "-nostats", "-ss", f"{t0:.2f}", "-t", f"{length}", "-i", a, "-ss", f"{t0:.2f}", "-t", f"{length}", "-i", b,
               "-lavfi", "[0:v][1:v]ssim", "-f", "null", "-"]).stderr
    m = re.search(r"All:([0-9.]+)", out)
    return float(m.group(1)) if m else 0.0


def beat_sheets():
    """Every beat at its narration time, for the visual review."""
    items = []
    for e in R.BEATS:
        t = R.beat_time(e)
        _, img = R.frame_at(t)
        items.append((f"{e['id']}  {int(t // 60)}:{t % 60:05.2f}", Image.fromarray(R.add_progress(np.asarray(img), t))))
    return R.contact_sheets(items, os.path.join(R.OUT, "qa"), "beats")


def main():
    draft = "--draft" in sys.argv
    master = os.path.join(R.OUT, R.NAME + ".mp4")
    if not os.path.exists(master):
        sys.exit(f"{master} not found: run python engine/render.py <project> first.")
    info = probe(master)
    v = next(s for s in info["streams"] if s["codec_type"] == "video")
    a = next((s for s in info["streams"] if s["codec_type"] == "audio"), None)
    dur = float(info["format"]["duration"])
    target = parse_length(R.VIDEO.get("maxLength"), 300.0)
    gate("Duration", dur <= target + 0.5, f"{dur:.1f} s (target at most {target:.0f} s)")
    frames, expect = int(v.get("nb_frames", 0)), round(float(v.get("duration", dur)) * R.FPS)
    gate("Frame count", abs(frames - expect) <= 2, f"{frames} frames at {R.FPS} fps ({expect} expected)")
    gate("Audio and video length", a is not None and abs(float(a["duration"]) - float(v["duration"])) <= 0.15,
         f"video {float(v['duration']):.2f} s, audio {float(a['duration']) if a else 0:.2f} s")
    drafts = [k for k, x in R.MAN.items() if x.get("placeholder")]
    gate("Final narration", not drafts, f"{len(drafts)} placeholder clips" if drafts else "every beat synthesized", skip=draft)
    if not draft:
        out = run([tool("ffmpeg"), "-hide_banner", "-nostats", "-i", master, "-map", "0:a", "-af", "ebur128=peak=true", "-f", "null", "-"]).stderr
        m = re.findall(r"I:\s+(-?[0-9.]+) LUFS", out)
        lufs = float(m[-1]) if m else 0.0
        gate("Loudness", abs(lufs + 16) <= 1, f"{lufs:.1f} LUFS integrated (target −16 ± 1)")
        out = run([tool("ffmpeg"), "-hide_banner", "-nostats", "-i", master, "-map", "0:a", "-af", "silencedetect=noise=-38dB:d=0.25", "-f", "null", "-"]).stderr
        onsets = [float(x) for x in re.findall(r"silence_end: ([0-9.]+)", out)] or [0.0]
        worst = max(min(abs(o - e["audio_at"]) for o in onsets) for e in R.BEATS)
        gate("Narration timing", worst <= 0.1, f"worst onset {worst * 1000:.0f} ms from schedule across {len(R.BEATS)} beats")
    else:
        gate("Loudness", True, "draft", skip=True)
        gate("Narration timing", True, "draft", skip=True)
    srt = os.path.join(R.OUT, R.NAME + ".srt")
    cues = open(srt, encoding="utf-8").read().strip().split("\n\n") if os.path.exists(srt) else []
    lines = max((len(c.split("\n")) - 2 for c in cues), default=0)
    aliases = [p.get("alias") for p in R.SB.get("voice", {}).get("pronunciations", []) if p.get("alias")]
    text = " ".join(cues)
    leaks = [x for x in aliases if x in text and x not in " ".join(e["text"] for e in R.BEATS)]
    gate("Captions", bool(cues) and lines <= 2 and not leaks, f"{len(cues)} cues, at most {lines} lines" + (f", spoken forms leaked: {leaks}" if leaks else ""))
    gate("Chapters", len(info.get("chapters", [])) == len(R.CHAPTERS), f"{len(info.get('chapters', []))} embedded, {len(R.CHAPTERS)} scenes")
    share = master[:-4] + "-share.mp4"
    if os.path.exists(share):
        size = os.path.getsize(share) / 1048576
        windows = ([sc for sc in R.SCENES if sc["kind"] == "ui"][:1] + [sc for sc in R.SCENES if sc["kind"] == "three"][:1]) or R.SCENES[:1]
        scores = [ssim(share, master, sc["t0"] + 1.0) for sc in windows] or [1.0]
        gate("Share copy", size <= 64 and min(scores) >= 0.99, f"{size:.1f} MiB, SSIM {', '.join(f'{s:.3f}' for s in scores)} against the master")
    sheets = [] if "--no-contact" in sys.argv else beat_sheets()
    report = ["# QA report", "", f"Video: `{os.path.basename(master)}`" + (" (draft)" if draft else ""), "",
              "| Gate | Result | Detail |", "|---|---|---|"] + [f"| {n} | {s} | {d} |" for n, s, d in RESULTS]
    if sheets:
        report += ["", "Contact sheets for the visual review (every beat at its narration time):", ""] + [f"- `{os.path.relpath(p, R.PROJECT)}`" for p in sheets]
    with open(os.path.join(R.OUT, "qa-report.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(report) + "\n")
    for n, s, d in RESULTS:
        print(f"{s:4s}  {n}: {d}")
    if sheets:
        print(f"contact sheets: {len(sheets)} in out/qa/ (review each one)")
    sys.exit(1 if any(s == "FAIL" for _, s, _ in RESULTS) else 0)


if __name__ == "__main__":
    main()
