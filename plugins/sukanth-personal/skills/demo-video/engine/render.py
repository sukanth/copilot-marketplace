#!/usr/bin/env python3
"""Compose the video from slides, captured screens, 3D frames and narration.

python engine/render.py <project>                 full render -> out/<name>.mp4 (+ .srt, .vtt, chapters)
python engine/render.py <project> --stills 5,62   write PNG stills at those seconds to out/stills/ (no encode; 3D stills
                                                  are rendered on demand, so no 3D frames are needed)
python engine/render.py <project> --stills beats  a still of every beat at its narration time, plus contact sheets
                                                  out/stills/sheet-NN.png (--stills scenes: one per scene)
python engine/render.py <project> --preview       fast full-length draft -> out/preview.mp4 (no captions or chapters)
python engine/render.py <project> --range 60 90   fast draft of that time range -> out/preview.mp4
python engine/render.py <project> --cues          write three/<scene>.json (3D content and beat timings)
"""
import bisect
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import time
import wave

import numpy as np
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import (ENGINE, architecture, focus_ids, load_storyboard, output_name, project_dir, read_json, scene_chapter,  # noqa: E402
                    tool, ui_chip, video, write_json)

PROJECT = project_dir()
SB = load_storyboard(PROJECT)
SCENES = SB["scenes"]
VIDEO = video(SB)
W, H, FPS, SR = 1920, 1080, 30, 48000
OUT = os.path.join(PROJECT, "out")
SHOTS = os.path.join(PROJECT, "capture", "shots")
SLIDES = os.path.join(PROJECT, "slides", "png")
HAS_UI = any(sc["kind"] == "ui" for sc in SCENES)
META = read_json(os.path.join(SHOTS, "meta.json")) if HAS_UI else {"shots": {}}
DSF = META.get("dsf", 2)
MAN = read_json(os.path.join(PROJECT, "audio", "manifest.json"), default={})
NAME = output_name(SB)
FFMPEG = tool("ffmpeg", "Install FFmpeg 6 or later and put it on PATH.")

ACCENT = (40, 153, 245)
NAVY = np.array((9, 20, 36), np.float32)
DIM = 0.58
XF_SCENE, XF_STEP, CAM_MOVE, HL_IN = 0.6, 0.45, 0.9, 0.35
T_CURSOR, T_CLICK, T_XF = 0.7, 0.22, 0.5
TAIL, SCENE_TAIL, END_HOLD = 0.25, 0.45, 2.0
UI_LEAD, SLIDE_LEAD = 0.4, 0.35
THREE = os.path.join(PROJECT, "three")


def clamp(v, a=0.0, b=1.0):
    return a if v < a else b if v > b else v


def ease(p):
    p = clamp(p)
    return 4 * p * p * p if p < 0.5 else 1 - (-2 * p + 2) ** 3 / 2


def lerp(a, b, p):
    return a + (b - a) * p


def lerp_t(a, b, p):
    return tuple(lerp(x, y, p) for x, y in zip(a, b))


def font(size):
    return ImageFont.truetype(os.path.join(ENGINE, "fonts", "Inter-SemiBold.ttf"), size)


F_LABEL, F_CHAP = font(27), font(19)


# ── geometry ────────────────────────────────────────────────────────────────
def box(expr, shot):
    boxes = META["shots"][shot]["boxes"]
    if isinstance(expr, str):
        b = boxes[expr]
        return (b["x"], b["y"], b["w"], b["h"])
    if expr and expr[0] == "u":
        rs = [box(e, shot) for e in expr[1:]]
        x0, y0 = min(r[0] for r in rs), min(r[1] for r in rs)
        return (x0, y0, max(r[0] + r[2] for r in rs) - x0, max(r[1] + r[3] for r in rs) - y0)
    if expr and expr[0] == "pad":
        x, y, w, h = box(expr[1], shot)
        p = expr[2]
        return (x - p, y - p, w + 2 * p, h + 2 * p)
    if len(expr) == 4:
        return tuple(float(v) for v in expr)
    raise ValueError(expr)


def union_rect(rects):
    x0, y0 = min(r[0] for r in rects), min(r[1] for r in rects)
    return (x0, y0, max(r[0] + r[2] for r in rects) - x0, max(r[1] + r[3] for r in rects) - y0)


def cam_rect(c, shot, focus=()):
    """Camera rectangle on a shot. c is [x, y, width], a box to frame ("name" or {"box": expr, "width": w, "pad": p}),
    or None to frame the focus rectangles (the beat's highlights). A framed box larger than the camera follows the
    focus inside it, or aligns to its top left when there is no focus."""
    size = META["shots"][shot]["size"]
    if c is None or isinstance(c, (str, dict)):
        if c is None and not focus:
            raise SystemExit(f"A beat on shot '{shot}' needs a cam or highlight boxes to frame.")
        spec = {} if c is None else {"box": c} if isinstance(c, str) else c
        bx, by, bw, bh = union_rect(focus) if c is None else box(spec["box"], shot)
        pad = spec.get("pad", 48)
        w = min(size["w"], spec.get("width") or min(1600, max(1100, bw + 2 * pad)))
        h = w * 9 / 16
        fr = union_rect(focus) if focus else None

        def place(b0, blen, span, f0=None, flen=None):
            if blen + 2 * pad <= span:
                return b0 + blen / 2 - span / 2
            if f0 is not None:
                return clamp(f0 + flen / 2 - span / 2, b0 - pad, b0 + blen + pad - span)
            return b0 - pad

        c = (place(bx, bw, w, *(fr[0], fr[2]) if fr else ()), place(by, bh, h, *(fr[1], fr[3]) if fr else ()), w)
    x, y, w = c
    h = w * 9 / 16
    return (clamp(x, 0, size["w"] - w), clamp(y, 0, size["h"] - h), w, h)


def to_screen(r, cam, pad=7):
    x, y, w, h = r
    cx, cy, cw, _ = cam
    s = W / cw
    return ((x - cx) * s - pad, (y - cy) * s - pad, (x + w - cx) * s + pad, (y + h - cy) * s + pad)


def point_screen(r, cam):
    x0, y0, x1, y1 = to_screen(r, cam, 0)
    return ((x0 + x1) / 2, (y0 + y1) / 2)


# ── assets ──────────────────────────────────────────────────────────────────
_shots, _slides = {}, {}


def shot_img(name):
    if name not in _shots:
        _shots[name] = Image.open(os.path.join(SHOTS, name + ".png")).convert("RGB")
    return _shots[name]


def render_shot(name, cam, hq):
    x, y, w, h = cam
    img = shot_img(name)
    x = clamp(x, 0, img.width / DSF - w)
    y = clamp(y, 0, img.height / DSF - h)
    return img.resize((W, H), Image.LANCZOS if hq else Image.BILINEAR, box=(x * DSF, y * DSF, (x + w) * DSF, (y + h) * DSF))


def slide_img(sid, step):
    key = (sid, step)
    if key not in _slides:
        im = Image.open(os.path.join(SLIDES, f"{sid}_{step}.png")).convert("RGB")
        _slides[key] = im.resize((int(W * 1.25), int(H * 1.25)), Image.LANCZOS)
    return _slides[key]


def render_slide(sid, step, zoom, hq):
    im = slide_img(sid, step)
    bw, bh = im.size
    cw, ch = bw / zoom, bh / zoom
    x0, y0 = (bw - cw) / 2, (bh - ch) * 0.45
    return im.resize((W, H), Image.BICUBIC if hq else Image.BILINEAR, box=(x0, y0, x0 + cw, y0 + ch))


def make_cursor():
    s, k = 6, 1.35
    pts = [(0, 0), (0, 23), (5.6, 17.6), (9.6, 26.6), (13.2, 25.1), (9.2, 16.2), (16.6, 16.2)]
    big = Image.new("RGBA", (26 * s, 34 * s), (0, 0, 0, 0))
    d = ImageDraw.Draw(big)
    d.polygon([((x + 3) * s, (y + 3) * s) for x, y in pts], fill=(255, 255, 255, 255), outline=(20, 20, 20, 255), width=int(1.7 * s))
    sprite = big.resize((int(26 * k), int(34 * k)), Image.LANCZOS)
    shadow = Image.new("RGBA", sprite.size, (0, 0, 0, 0))
    shadow.putalpha(sprite.getchannel("A").point(lambda a: int(a * 0.35)))
    return sprite, shadow, (3 * k, 3 * k)


CURSOR, CURSOR_SHADOW, HOTSPOT = make_cursor()


# ── timeline ────────────────────────────────────────────────────────────────
def build():
    beats, t = [], 0.0
    prev = None
    cursor_pos = (W * 0.72, H * 0.84)
    for si, sc in enumerate(SCENES):
        for bi, b in enumerate(sc["beats"]):
            e = dict(b, scene=sc, si=si, bi=bi, kind=sc["kind"], prev=prev)
            if b["id"] not in MAN or MAN[b["id"]].get("text") != b["text"]:
                sys.exit(f"Narration for beat '{b['id']}' is missing or out of date: run python engine/tts.py <project> first.")
            e["dur"] = MAN[b["id"]]["duration"]
            e["wav"] = os.path.join(PROJECT, MAN[b["id"]]["path"])
            first_in_scene = bi == 0
            if e["kind"] == "ui":
                shot = b["shot"]
                e["hl_r"] = [box(h, shot) for h in b.get("hl", [])]
                e["cam_r"] = cam_rect(b.get("cam"), shot, e["hl_r"])
                if "click" in b:
                    pshot = prev["shot"]
                    e["click_r"] = box(b["click"], pshot)
                    e["pre_r"] = cam_rect(b["pre"], pshot, [e["click_r"]]) if "pre" in b else prev["cam_r"]
                    e["t_pre"] = 0.7 if max(abs(a - c) for a, c in zip(e["pre_r"], prev["cam_r"])) > 1 else 0.0
                    e["click_pt"] = point_screen(e["click_r"], e["pre_r"])
                    e["cursor_from"] = cursor_pos
                    cursor_pos = e["click_pt"]
                    lead = e["t_pre"] + T_CURSOR + T_CLICK + T_XF + 0.35
                elif prev is None or prev["kind"] != "ui":
                    lead = XF_SCENE + 0.35
                else:
                    lead = UI_LEAD
            else:
                if si == 0 and bi == 0:
                    lead = 1.0
                elif first_in_scene:
                    lead = XF_SCENE + 0.35
                else:
                    lead = SLIDE_LEAD
            last_in_scene = bi == len(sc["beats"]) - 1
            e["start"] = t
            e["audio_at"] = t + lead
            e["end"] = e["audio_at"] + e["dur"] + (SCENE_TAIL if last_in_scene else TAIL)
            t = e["end"]
            beats.append(e)
            prev = e
    for sc in SCENES:
        bs = [e for e in beats if e["scene"] is sc]
        sc["t0"], sc["t1"] = bs[0]["start"], bs[-1]["end"]
    return beats, t + END_HOLD


BEATS, TOTAL = build()
STARTS = [e["start"] for e in BEATS]
CHAPTERS = [(sc["t0"], scene_chapter(sc, VIDEO)) for sc in SCENES]


def beat_time(e):
    """The moment a beat is judged: shortly after its narration starts, when its spotlight and label are settled."""
    return round(e["audio_at"] + min(1.2, e["dur"] * 0.6), 2)


def contact_sheets(items, folder, prefix):
    """Tile (label, image) pairs nine to a 1920×1080 sheet; returns the sheet paths."""
    os.makedirs(folder, exist_ok=True)
    paths = []
    for i in range(0, len(items), 9):
        sheet = Image.new("RGB", (W, H), (20, 20, 20))
        for k, (label, img) in enumerate(items[i:i + 9]):
            tile = img.resize((640, 360), Image.LANCZOS)
            d = ImageDraw.Draw(tile)
            d.rectangle((0, 0, 8 + 7 * len(label), 24), fill=(0, 0, 0))
            d.text((6, 5), label, fill=(255, 220, 0))
            sheet.paste(tile, ((k % 3) * 640, (k // 3) * 360))
        paths.append(os.path.join(folder, f"{prefix}-{i // 9 + 1:02d}.png"))
        sheet.save(paths[-1])
    return paths


def beat_at(t):
    i = max(0, bisect.bisect_right(STARTS, t) - 1)
    return BEATS[min(i, len(BEATS) - 1)]


# ── state model ─────────────────────────────────────────────────────────────
def ui_state(e, t):
    """Return layers [(shot, cam, weight)], spot (rects_css, cam_for_rects, alpha), label, cursor, ripple."""
    lt = t - e["start"]
    prev = e["prev"]
    st = {"layers": [], "spot": None, "label": None, "cursor": None, "ripple": None, "chip": ui_chip(e["scene"], VIDEO)}
    pui = prev if prev is not None and prev["kind"] == "ui" else None

    def label_for(beat, rects, cam, a):
        if beat.get("label") and rects:
            st["label"] = (beat["label"], [to_screen(r, cam) for r in rects], a)

    if "click" in e:
        tp = e["t_pre"]
        t_cur0, t_clk, t_xf = tp, tp + T_CURSOR, tp + T_CURSOR + T_CLICK
        if lt < t_xf:
            cam = lerp_t(pui["cam_r"], e["pre_r"], ease(lt / tp)) if tp > 0 else e["pre_r"]
            st["layers"] = [(pui["shot"], cam, 1.0)]
            a = 1 - clamp(lt / 0.25)
            if a > 0 and pui["hl_r"]:
                st["spot"] = (pui["hl_r"], cam, a)
                label_for(pui, pui["hl_r"], cam, a)
        else:
            p_x = ease((lt - t_xf) / T_XF)
            cam_new = lerp_t(e["pre_r"], e["cam_r"], ease((lt - t_xf - T_XF) / CAM_MOVE))
            if p_x >= 1:
                st["layers"] = [(e["shot"], cam_new, 1.0)]
            elif "reveal" in e:
                mode, y0 = e["reveal"]
                if isinstance(y0, (str, list)):
                    rb = box(y0, pui["shot"])
                    y0 = rb[1] + rb[3]
                dh = abs(META["shots"][e["shot"]]["size"]["h"] - META["shots"][pui["shot"]]["size"]["h"])
                st["layers"] = [("reveal", pui["shot"], e["shot"], e["pre_r"], mode, y0, dh, p_x)]
            else:
                st["layers"] = [(pui["shot"], e["pre_r"], 1 - p_x), (e["shot"], cam_new, p_x)]
            a = clamp((lt - (t_xf + T_XF + 0.6)) / HL_IN)
            if a > 0 and e["hl_r"]:
                st["spot"] = (e["hl_r"], cam_new, a)
                label_for(e, e["hl_r"], cam_new, clamp((lt - (t_xf + T_XF + 0.7)) / 0.3))
        if t_cur0 <= lt < t_xf + T_XF + 0.8:
            p = ease((lt - t_cur0) / T_CURSOR)
            x, y = lerp_t(e["cursor_from"], e["click_pt"], p)
            fade_in = clamp((lt - t_cur0) / 0.15)
            fade_out = 1 - clamp((lt - (t_xf + T_XF + 0.5)) / 0.3)
            st["cursor"] = (x, y, min(fade_in, fade_out))
        if t_clk <= lt < t_clk + 0.45:
            st["ripple"] = (*e["click_pt"], (lt - t_clk) / 0.45)
        return st

    if pui is None:
        st["layers"] = [(e["shot"], e["cam_r"], 1.0)]
        a = clamp((lt - (XF_SCENE + 0.1)) / HL_IN)
        if a > 0 and e["hl_r"]:
            st["spot"] = (e["hl_r"], e["cam_r"], a)
            label_for(e, e["hl_r"], e["cam_r"], a)
        return st

    p = ease(lt / CAM_MOVE)
    cam = lerp_t(pui["cam_r"], e["cam_r"], p)
    px = ease(lt / T_XF) if pui["shot"] != e["shot"] else 1.0
    st["layers"] = [(e["shot"], cam, 1.0)] if px >= 1 else [(pui["shot"], cam, 1.0), (e["shot"], cam, px)]
    same = pui["shot"] == e["shot"] and len(pui["hl_r"]) == len(e["hl_r"]) and e["hl_r"]
    if same:
        rects = [lerp_t(a, b, p) for a, b in zip(pui["hl_r"], e["hl_r"])]
        st["spot"] = (rects, cam, 1.0)
        if lt < 0.22 and pui.get("label"):
            label_for(pui, rects, cam, 1 - lt / 0.22)
        else:
            label_for(e, rects, cam, clamp((lt - 0.3) / 0.3))
    else:
        a_out = 1 - clamp(lt / 0.25)
        a_in = clamp((lt - 0.3) / HL_IN)
        if a_out > 0 and pui["hl_r"]:
            st["spot"] = (pui["hl_r"], cam, a_out)
            label_for(pui, pui["hl_r"], cam, a_out)
        elif a_in > 0 and e["hl_r"]:
            st["spot"] = (e["hl_r"], cam, a_in)
            label_for(e, e["hl_r"], cam, a_in)
    return st


def slide_zoom(e, t):
    sc = e["scene"]
    return 1.0 + 0.022 * clamp((t - sc["t0"]) / max(1e-6, sc["t1"] - sc["t0"]))


# ── drawing ─────────────────────────────────────────────────────────────────
def reveal_frame(old_shot, new_shot, cam, mode, y0_css, dh_css, p, hq):
    """Accordion transition: the inserted section opens (or closes) at y0 and pushes the content below it."""
    old = np.asarray(render_shot(old_shot, cam, hq))
    new = np.asarray(render_shot(new_shot, cam, hq))
    s = W / cam[2]
    y0 = int(round(clamp((y0_css - cam[1]) * s, 0, H)))
    open_px = int(round((p if mode == "expand" else 1 - p) * dh_css * s))
    out = np.empty_like(new)
    out[:y0] = new[:y0]
    top, bottom = (new, old) if mode == "expand" else (old, new)
    y1 = min(H, y0 + open_px)
    out[y0:y1] = top[y0:y1]
    rest = H - y1
    if rest > 0:
        out[y1:] = bottom[y0:y0 + rest]
    return Image.fromarray(out)


def compose_ui(st, hq):
    frame = None
    for layer in st["layers"]:
        if layer[0] == "reveal":
            frame = reveal_frame(*layer[1:], hq)
            continue
        shot, cam, w = layer
        img = render_shot(shot, cam, hq)
        frame = img if frame is None else Image.blend(frame, img, w)
    ov = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    if st["spot"]:
        rects_css, cam, a = st["spot"]
        rects = [to_screen(r, cam) for r in rects_css]
        mask = Image.new("L", (W, H), 0)
        md = ImageDraw.Draw(mask)
        for r in rects:
            md.rounded_rectangle(r, radius=12, fill=255)
        arr = np.asarray(frame, np.float32)
        k = (DIM * a) * (1.0 - np.asarray(mask, np.float32) / 255.0)
        arr = arr * (1 - k[..., None]) + NAVY * k[..., None]
        frame = Image.fromarray(arr.astype(np.uint8))
        for r in rects:
            d.rounded_rectangle((r[0] - 3, r[1] - 3, r[2] + 3, r[3] + 3), radius=15, outline=(255, 255, 255, int(235 * a)), width=2)
            d.rounded_rectangle(r, radius=12, outline=ACCENT + (int(255 * a),), width=3)
    if st["label"]:
        draw_label(d, *st["label"])
    if st["chip"]:
        text = st["chip"]
        ca = 1.0
        if st["spot"]:
            bx = chapter_box(d, text)
            if any(r[0] < bx[2] + 10 and r[2] > bx[0] - 10 and r[1] < bx[3] + 10 and r[3] > bx[1] - 10 for r in rects):
                ca = 1.0 - st["spot"][2]
        draw_chapter(d, text, ca)
    if st["ripple"]:
        x, y, p = st["ripple"]
        r = lerp(8, 42, ease(p))
        d.ellipse((x - r, y - r, x + r, y + r), outline=ACCENT + (int(255 * (1 - p)),), width=4)
    out = frame.convert("RGBA")
    out.alpha_composite(ov)
    if st["cursor"]:
        x, y, a = st["cursor"]
        if a > 0.01:
            sp = CURSOR.copy()
            sp.putalpha(CURSOR.getchannel("A").point(lambda v: int(v * a)))
            sh = CURSOR_SHADOW.copy()
            sh.putalpha(CURSOR_SHADOW.getchannel("A").point(lambda v: int(v * a)))
            ox, oy = int(x - HOTSPOT[0]), int(y - HOTSPOT[1])
            out.alpha_composite(sh, (ox + 2, oy + 3))
            out.alpha_composite(sp, (ox, oy))
    return out.convert("RGB")


def draw_label(d, text, rects, a):
    if a <= 0.01:
        return
    x0, y0 = min(r[0] for r in rects), min(r[1] for r in rects)
    y1 = max(r[3] for r in rects)
    w, h = int(d.textlength(text, font=F_LABEL) + 66), 50
    x = clamp(x0, 28, W - w - 28)
    if y0 - h - 14 >= 20:
        y = y0 - h - 14
    elif y1 + 14 + h <= H - 84:
        y = y1 + 14
    else:
        y = clamp(y0 + 16, 20, H - 84 - h)
    y += (1 - a) * 10
    d.rounded_rectangle((x, y + 4, x + w, y + h + 4), radius=25, fill=(0, 0, 0, int(60 * a)))
    d.rounded_rectangle((x, y, x + w, y + h), radius=25, fill=(11, 24, 44, int(242 * a)), outline=ACCENT + (int(255 * a),), width=2)
    d.ellipse((x + 21, y + h / 2 - 6, x + 33, y + h / 2 + 6), fill=ACCENT + (int(255 * a),))
    d.text((x + 45, y + h / 2), text, font=F_LABEL, fill=(255, 255, 255, int(255 * a)), anchor="lm")


def chapter_box(d, text):
    return (28, H - 76, 28 + int(d.textlength(text, font=F_CHAP) + 40), H - 36)


def draw_chapter(d, text, a=1.0):
    if a <= 0.01:
        return
    x0, y0, x1, y1 = chapter_box(d, text)
    d.rounded_rectangle((x0, y0, x1, y1), radius=20, fill=(11, 24, 44, int(215 * a)))
    d.text((x0 + 20, (y0 + y1) / 2), text, font=F_CHAP, fill=(214, 231, 250, int(255 * a)), anchor="lm")


def rnd(v):
    if isinstance(v, float):
        return round(v, 3)
    if isinstance(v, (tuple, list)):
        return tuple(rnd(x) for x in v)
    return v


def frame_at(t, hq=True, _cache={}):
    """Returns (key, PIL image) for the base frame at time t (progress bar excluded)."""
    if t >= BEATS[-1]["end"]:
        key, img = frame_at(BEATS[-1]["end"] - 1e-3, hq)
        fade = clamp((t - (TOTAL - 1.4)) / 1.2)
        if fade <= 0:
            return key, img
        return (key, round(fade, 3)), Image.blend(img, Image.new("RGB", (W, H), (0, 0, 0)), fade)
    e = beat_at(t)
    lt = t - e["start"]
    if e["kind"] == "slide":
        z = slide_zoom(e, t)
        prev_step = e["prev"]["step"] if e["bi"] > 0 else None
        p = ease(lt / XF_STEP) if prev_step else 1.0
        key = ("s", e["id"], round(z, 4), round(p, 3))
        img = render_slide(e["scene"]["id"], e["step"], z, hq)
        if p < 1:
            img = Image.blend(render_slide(e["scene"]["id"], prev_step, z, hq), img, p)
        if e["si"] == 0 and e["bi"] == 0:
            f = clamp(lt / 1.0)
            if f < 1:
                key = key + (round(f, 3),)
                img = Image.blend(Image.new("RGB", (W, H), (0, 0, 0)), img, ease(f))
    elif e["kind"] == "three":
        n = int(round((t - e["scene"]["t0"]) * FPS))
        key = ("t", e["scene"]["id"], n)
        if _cache.get("key") == key:
            return key, _cache["img"]
        img = Image.open(STILL_3D[t]).convert("RGB") if t in STILL_3D else three_frame(e["scene"]["id"], n)
    else:
        st = ui_state(e, t)
        key = ("u", e["id"], rnd(st["layers"]),
               None if not st["spot"] else (tuple(tuple(round(v, 2) for v in r) for r in st["spot"][0]), tuple(round(v, 2) for v in st["spot"][1]), round(st["spot"][2], 3)),
               None if not st["label"] else (st["label"][0], round(st["label"][2], 3)),
               None if not st["cursor"] else tuple(round(v, 1) for v in st["cursor"]),
               None if not st["ripple"] else tuple(round(v, 3) for v in st["ripple"]))
        if _cache.get("key") == key:
            return key, _cache["img"]
        img = compose_ui(st, hq)
    # scene crossfade from the previous scene's final frame
    if e["bi"] == 0 and e["si"] > 0 and "click" not in e:
        p = ease(lt / XF_SCENE)
        prev_end = e["prev"]["end"] - 1e-3
        if p < 1:
            pk, pimg = _final(prev_end, hq)
            key = (key, pk, round(p, 3))
            img = Image.blend(pimg, img, p)
    _cache["key"], _cache["img"] = key, img
    return key, img


_three_counts = {}
STILL_3D = {}


def three_frame(scene_id, n):
    """A pre-rendered frame of a 3D scene (three/frames/<scene>/f<n>.png), clamped to the rendered range."""
    folder = os.path.join(THREE, "frames", scene_id)
    if scene_id not in _three_counts:
        if not os.path.isdir(folder):
            sys.exit(f"No 3D frames for scene '{scene_id}': run node engine/render_three.mjs <project> first.")
        _three_counts[scene_id] = len([f for f in os.listdir(folder) if f.endswith(".png")])
    count = _three_counts[scene_id]
    path = os.path.join(folder, f"f{min(max(n, 0), count - 1):05d}.png")
    img = Image.open(path).convert("RGB")
    return img if img.size == (W, H) else img.resize((W, H), Image.LANCZOS)


def three_cues():
    """Per 3D scene: duration and each beat's focus and narration start, relative to the scene start."""
    cues = {}
    for sc in SCENES:
        if sc["kind"] != "three":
            continue
        bs = [e for e in BEATS if e["scene"] is sc]
        arch = architecture(sc)
        cues[sc["id"]] = dict(fps=FPS, width=W, height=H, duration=round(sc["t1"] - sc["t0"], 3),
                              beats=[dict(id=e["id"], focus=focus_ids(e.get("focus"), arch), start=round(e["start"] - sc["t0"], 3),
                                          at=round(e["audio_at"] - sc["t0"], 3), end=round(e["end"] - sc["t0"], 3))
                                     for e in bs],
                              architecture=arch, name=VIDEO["name"])
    return cues


def cues_digest(data):
    """SHA-1 of three/<scene>.json exactly as write_json writes it; render_three.mjs stamps its frames with the same."""
    return hashlib.sha1(json.dumps(data, indent=1, ensure_ascii=False).encode("utf-8")).hexdigest()


def check_three_frames():
    """3D frames must come from the current timeline; a rebuild that skipped them would play out of sync."""
    for sid, data in three_cues().items():
        stamp = os.path.join(THREE, "frames", sid, "cues.sha1")
        have = open(stamp).read().strip() if os.path.isfile(stamp) else None
        if have != cues_digest(data):
            sys.exit(f"The 3D frames for scene '{sid}' don't match the current narration timing. "
                     "Rebuild with: python engine/build.py <project> --from cues")


def three_stills(times):
    """Render 3D stills on demand (no frame sequence needed): {t: path} for the times that fall in 3D scenes."""
    want, need = {}, []
    for t in times:
        t = min(t, BEATS[-1]["end"] - 1e-3)  # the final hold repeats the last frame
        e = beat_at(t)
        need.append(t)
        if e["bi"] == 0 and e["si"] > 0 and e["prev"]["kind"] == "three" and t - e["start"] < XF_SCENE:
            need.append(e["prev"]["end"] - 1e-3)  # the crossfade starts from the 3D scene's last frame
    for t in need:
        e = beat_at(min(t, BEATS[-1]["end"] - 1e-3))
        if e["kind"] == "three":
            want.setdefault(e["scene"]["id"], []).append((t, f"{t - e['scene']['t0']:.3f}"))
    out = {}
    for sid, pairs in want.items():
        write_json(os.path.join(THREE, f"{sid}.json"), three_cues()[sid])
        node = tool("node", "Install Node.js 18 or later.")
        subprocess.run([node, os.path.join(ENGINE, "render_three.mjs"), PROJECT, "--scene", sid, "--stills", ",".join(s for _, s in pairs)], check=True)
        for t, s in pairs:
            out[t] = os.path.join(THREE, "stills", f"{sid}_{s}.png")
    return out


_finals = {}


def _final(t, hq):
    if t not in _finals:
        _finals.clear()
        _finals[t] = frame_at(t, hq, {})
    return _finals[t]


def add_progress(arr, t):
    out = arr.copy()
    fill = int(W * clamp(t / TOTAL))
    band = out[H - 6:H]
    band[:] = (band.astype(np.float32) * 0.55 + np.array((12, 24, 44), np.float32) * 0.45).astype(np.uint8)
    band[:, :fill] = ACCENT
    for c0, _ in CHAPTERS[1:]:
        x = int(W * c0 / TOTAL)
        band[:, max(0, x - 1):x + 1] = (12, 24, 44)
    return out


# ── audio, captions, chapters ───────────────────────────────────────────────
def read_wav(path):
    with wave.open(path) as w:
        assert w.getframerate() == SR
        return np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768


def write_audio(path):
    mix = np.zeros(int(TOTAL * SR) + SR, np.float32)
    for e in BEATS:
        x = read_wav(e["wav"])
        i = int(round(e["audio_at"] * SR))
        mix[i:i + len(x)] += x
    mix *= 10 ** (-1.0 / 20) / max(1e-6, np.abs(mix).max())
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((mix * 32767).astype(np.int16).tobytes())


def ts(t, sep=","):
    ms = int(round(t * 1000))
    return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d}{sep}{ms % 1000:03d}"


def chunks(text, limit=84):
    import re
    parts = re.split(r"(?<=[.!?;:])\s+", text)
    out = []
    for p in parts:
        while len(p) > limit:
            cut = p.rfind(", ", 0, limit)
            cut = cut + 1 if cut > 30 else p.rfind(" ", 0, limit)
            out.append(p[:cut].strip())
            p = p[cut:].strip()
        if p:
            out.append(p)
    merged = []
    for c in out:
        if merged and len(merged[-1]) + len(c) + 1 <= limit and len(c) < 30:
            merged[-1] += " " + c
        else:
            merged.append(c)
    return merged


def wrap2(s, width=46):
    if len(s) <= width:
        return s
    mid = len(s) // 2
    left, right = s.rfind(" ", 0, mid + 6), s.find(" ", mid - 6)
    cut = left if left > 0 and (right < 0 or mid - left <= right - mid) else right
    return s[:cut] + "\n" + s[cut + 1:]


def write_captions(srt_path, vtt_path):
    cues = []
    for e in BEATS:
        cs = chunks(e["text"])
        total = sum(len(c) for c in cs)
        t = e["audio_at"]
        for c in cs:
            d = e["dur"] * len(c) / total
            cues.append((t, t + d - 0.04, wrap2(c)))
            t += d
    with open(srt_path, "w", encoding="utf-8") as f:
        for i, (a, b, c) in enumerate(cues, 1):
            f.write(f"{i}\n{ts(a)} --> {ts(b)}\n{c}\n\n")
    with open(vtt_path, "w", encoding="utf-8") as f:
        f.write("WEBVTT\n\n")
        for a, b, c in cues:
            f.write(f"{ts(a, '.')} --> {ts(b, '.')}\n{c}\n\n")


def ffmeta(s):
    """Escape a value for an FFMETADATA file."""
    return re.sub(r"([=;#\\\n])", r"\\\1", str(s))


def write_chapters(meta_path, txt_path):
    with open(meta_path, "w", encoding="utf-8") as f:
        f.write(f";FFMETADATA1\ntitle={ffmeta(VIDEO['name'])}: {ffmeta(VIDEO['kind'].lower())}\n")
        for i, (t0, label) in enumerate(CHAPTERS):
            t1 = CHAPTERS[i + 1][0] if i + 1 < len(CHAPTERS) else TOTAL
            f.write(f"\n[CHAPTER]\nTIMEBASE=1/1000\nSTART={int(t0 * 1000)}\nEND={int(t1 * 1000)}\ntitle={ffmeta(label)}\n")
    with open(txt_path, "w", encoding="utf-8") as f:
        for t0, label in CHAPTERS:
            f.write(f"{int(t0 // 60)}:{int(t0 % 60):02d} {label}\n")


# ── main ────────────────────────────────────────────────────────────────────
X264 = ["-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p", "-g", str(FPS * 2), "-x264-params", "aq-mode=3",
        "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]
# RGB -> BT.709 limited-range 4:2:0. The workers convert in parallel, so each encoder only encodes (FFmpeg's own
# conversion is single-threaded and was the bottleneck). Elementwise math keeps each worker on one core.
def yuv420(arr):
    a = arr.astype(np.int32)
    y = ((187 * a[..., 0] + 629 * a[..., 1] + 63 * a[..., 2] + 512) >> 10) + 16
    q = a[0::2, 0::2] + a[1::2, 0::2] + a[0::2, 1::2] + a[1::2, 1::2]
    cb = ((-103 * q[..., 0] - 347 * q[..., 1] + 450 * q[..., 2] + 2048) >> 12) + 128
    cr = ((450 * q[..., 0] - 409 * q[..., 1] - 41 * q[..., 2] + 2048) >> 12) + 128
    return b"".join(p.astype(np.uint8).tobytes() for p in (y, cb, cr))


def encode_segment(job):
    """Render frames [n0, n1) and encode them, video only, to path."""
    n0, n1, path, preview = job
    cmd = [FFMPEG, "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
           *X264, "-preset", "veryfast" if preview else "medium", "-crf", "23" if preview else "18", "-threads", "2", "-an", path]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    last_key, last_arr = None, None
    for n in range(n0, n1):
        t = n / FPS
        key, img = frame_at(t, hq=not preview)
        if key != last_key:
            last_arr, last_key = np.asarray(img), key
        proc.stdin.write(yuv420(add_progress(last_arr, t)))
    proc.stdin.close()
    if proc.wait() != 0:
        raise RuntimeError(f"ffmpeg failed for {path}")
    return path


def render_segments(n0, n1, preview, workers=min(10, os.cpu_count() or 4), seg_frames=300):
    from concurrent.futures import ProcessPoolExecutor, as_completed
    seg_dir = os.path.join(OUT, "segments")
    os.makedirs(seg_dir, exist_ok=True)
    jobs = [(a, min(a + seg_frames, n1), os.path.join(seg_dir, f"seg{a:06d}.mp4"), preview) for a in range(n0, n1, seg_frames)]
    started = time.time()
    with ProcessPoolExecutor(max_workers=workers) as ex:
        futures = [ex.submit(encode_segment, j) for j in jobs]
        for i, f in enumerate(as_completed(futures), 1):
            f.result()
            el = time.time() - started
            print(f"  segments {i}/{len(jobs)}  elapsed {el:5.0f}s", flush=True)
    return [j[2] for j in jobs]


def mux(seg_paths, out_path, t0, t1):
    """Concatenate video segments (stream copy) with narration, captions and chapters. Never truncates to a shorter stream."""
    wav = os.path.join(OUT, "narration.wav")
    srt, vtt = os.path.join(OUT, NAME + ".srt"), os.path.join(OUT, NAME + ".vtt")
    meta, chap = os.path.join(OUT, "chapters.ffmeta"), os.path.join(OUT, "chapters.txt")
    write_audio(wav)
    write_captions(srt, vtt)
    write_chapters(meta, chap)
    lst = os.path.join(OUT, "segments", "list.txt")
    with open(lst, "w", encoding="utf-8") as f:
        for p in seg_paths:
            f.write(f"file '{os.path.basename(p)}'\n")
    full = t0 == 0 and t1 >= TOTAL
    cmd = [FFMPEG, "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", lst, "-ss", f"{t0:.3f}", "-t", f"{t1 - t0:.3f}", "-i", wav]
    if full:
        cmd += ["-i", srt, "-i", meta, "-map", "0:v", "-map", "1:a", "-map", "2:s", "-map_metadata", "3", "-map_chapters", "3",
                "-c:s", "mov_text", "-metadata:s:s:0", "language=eng"]
    else:
        cmd += ["-map", "0:v", "-map", "1:a"]
    cmd += ["-c:v", "copy", "-bsf:v", "h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0",
            "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-c:a", "aac", "-b:a", "192k", "-ar", str(SR), "-ac", "2",
            "-metadata:s:a:0", "language=eng", "-movflags", "+faststart", out_path]
    subprocess.run(cmd, check=True)


def encode(t0, t1, out_path, preview):
    os.makedirs(OUT, exist_ok=True)
    started = time.time()
    n0, n1 = int(round(t0 * FPS)), int(math.ceil(t1 * FPS))
    segs = render_segments(n0, n1, preview)
    mux(segs, out_path, t0, t1)
    print(f"wrote {out_path} in {time.time() - started:.0f}s (segments kept in out/segments)")


def main():
    args = sys.argv[1:]
    print(f"beats={len(BEATS)} total={TOTAL:.1f}s ({TOTAL / 60:.2f} min)")
    drafts = [k for k, v in MAN.items() if v.get("placeholder")]
    if drafts:
        print(f"note: {len(drafts)} beats use placeholder audio; this render is a draft")
    for t0, label in CHAPTERS:
        print(f"  {int(t0 // 60)}:{int(t0 % 60):02d}  {label}")
    if "--cues" in args:
        for sid, data in three_cues().items():
            write_json(os.path.join(THREE, f"{sid}.json"), data)
            print(f"wrote three/{sid}.json ({data['duration']:.2f} s, {len(data['beats'])} beats)")
        return
    missing = sorted({f"{e['scene']['id']}_{e['step']}.png" for e in BEATS if e["kind"] == "slide"
                      and not os.path.isfile(os.path.join(SLIDES, f"{e['scene']['id']}_{e['step']}.png"))})
    if missing:
        sys.exit(f"Slide images are missing ({', '.join(missing[:4])}): a beat's step is past its slide's last step, or the "
                 "slides weren't rendered. Run python engine/validate.py <project>, then the build.")
    if "--stills" in args:
        os.makedirs(os.path.join(OUT, "stills"), exist_ok=True)
        spec = args[args.index("--stills") + 1]
        picked = BEATS if spec in ("beats", "all") else [e for e in BEATS if e["bi"] == 0] if spec == "scenes" else None
        times = [beat_time(e) for e in picked] if picked else [float(x) for x in spec.split(",")]
        STILL_3D.update(three_stills(times))
        tiles = []
        for t in times:
            _, img = frame_at(t)
            img = Image.fromarray(add_progress(np.asarray(img), t))
            img.save(os.path.join(OUT, "stills", f"t{t:07.2f}.png"))
            tiles.append((f"{beat_at(t)['id']}  {int(t // 60)}:{t % 60:05.2f}", img))
        sheets = contact_sheets(tiles, os.path.join(OUT, "stills"), "sheet") if len(tiles) > 1 else []
        print(f"{len(tiles)} stills in out/stills/" + (f", {len(sheets)} contact sheets (sheet-NN.png)" if sheets else ""))
        return
    check_three_frames()
    if "--range" in args or "--preview" in args:
        i = args.index("--range") if "--range" in args else None
        t0, t1 = (float(args[i + 1]), float(args[i + 2])) if i is not None else (0.0, TOTAL)
        encode(t0, t1, os.path.join(OUT, "preview.mp4"), preview=True)
        return
    encode(0.0, TOTAL, os.path.join(OUT, NAME + ".mp4"), preview=False)


if __name__ == "__main__":
    main()
