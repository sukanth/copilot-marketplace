"""Shared helpers for the demo-video engine: project resolution, storyboard access, labels and the 3D model.

Every engine script takes the project folder as its first argument. Without one, it uses $PWV_PROJECT, then the
folder that contains engine/. Paths are always resolved relative to the project, so a project builds the same way
on Windows, macOS and Linux.
"""
import json
import os
import re
import shutil
import sys

ENV = "PWV_PROJECT"
ENGINE = os.path.dirname(os.path.abspath(__file__))

# Windows consoles and pipes may use a legacy code page: never crash on characters such as "→" or "─".
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(errors="replace")
    except (AttributeError, ValueError):
        pass


def project_dir(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    for a in argv:
        if not a.startswith("-") and os.path.isfile(os.path.join(a, "storyboard.json")):
            os.environ[ENV] = os.path.abspath(a)
            return os.environ[ENV]
    if os.environ.get(ENV):
        return os.environ[ENV]
    os.environ[ENV] = os.path.dirname(ENGINE)
    if not os.path.isfile(os.path.join(os.environ[ENV], "storyboard.json")):
        sys.exit("No storyboard.json found. Pass the project folder, for example: python engine/render.py .")
    return os.environ[ENV]


def read_json(path, default=None):
    if not os.path.exists(path):
        if default is not None:
            return default
        sys.exit(f"Missing file: {path}")
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1, ensure_ascii=False)


def load_storyboard(project):
    return read_json(os.path.join(project, "storyboard.json"))


def slug(s):
    return re.sub(r"[^A-Za-z0-9]+", "-", str(s)).strip("-") or "Video"


def video(sb):
    """The storyboard's video block (legacy key: product) with the engine defaults filled in."""
    v = dict(sb.get("video") or sb.get("product") or {})
    v.setdefault("name", "Untitled")
    v.setdefault("kind", "Executive walkthrough")
    v.setdefault("uiLabel", "Live walkthrough")
    return v


def output_name(sb):
    v = video(sb)
    return v.get("output") or f"{slug(v['name'])}-{slug(v['kind']).lower()}"


def ui_group(sc, v):
    """The group label of a screen scene: its chapter, else video.uiLabel ("" shows the section alone)."""
    return sc["chapter"] if "chapter" in sc else v.get("uiLabel", "")


def scene_chapter(sc, v):
    """Chapter title of a scene; screen scenes read "{group}: {section}"."""
    if sc.get("kind") != "ui":
        return sc.get("chapter", "")
    group, section = ui_group(sc, v), sc.get("section", "")
    return f"{group}: {section}" if group and section else group or section


def ui_chip(sc, v):
    group, section = ui_group(sc, v), sc.get("section", "")
    return "  ·  ".join(x for x in (group, section) if x).upper()


def tool(name, hint=""):
    """Absolute path of an executable on PATH (handles .exe/.cmd on Windows), or exit with a clear message."""
    path = shutil.which(name)
    if not path:
        sys.exit(f"'{name}' was not found on PATH. {hint}".strip())
    return path


def parse_length(s, default=300.0):
    """'5:00' or '300' -> seconds."""
    if not s:
        return default
    s = str(s).strip()
    if ":" in s:
        m, sec = s.split(":", 1)
        return int(m) * 60 + float(sec)
    return float(s)


# ── 3D flow model ───────────────────────────────────────────────────────────
SHAPES = ("db", "job", "store", "api", "gateway", "screens", "queue", "box", "model", "user", "docs")
SHAPE_COLOR = {"db": "blue", "job": "violet", "store": "green", "api": "orange", "gateway": "orange", "screens": "teal",
               "queue": "cyan", "box": "blue", "model": "violet", "user": "teal", "docs": "cyan"}
COLORS = ("blue", "cyan", "violet", "green", "orange", "teal", "yellow", "red")
CARD = ("chip", "kicker", "title", "resource", "lines")
# Legacy five-station form (sources, compute, store, serve, people): focus and signal names it accepted.
LEGACY_FOCUS = {"wide": ["wide"], "sources": ["sources"], "compute": ["compute"], "job": ["compute"], "store": ["store"],
                "serve": ["serve", "gateway", "people"], "api": ["serve", "gateway", "people"],
                "gateway": ["serve", "gateway", "people"], "people": ["serve", "gateway", "people"]}
LEGACY_SIGNAL = {"job": "compute", "api": "serve", "people": "serve", "gateway": "serve"}


def _card(d):
    return {k: d[k] for k in CARD if d.get(k) not in (None, "", [])}


def _legacy_stations(a):
    c, s, sv, p = (a.get(k) or {} for k in ("compute", "store", "serve", "people"))
    out = [{"id": "sources", "label": "Sources", "shape": "db", "items": [_card(x) for x in (a.get("sources") or [{"chip": "Source"}])]},
           {"id": "compute", "label": "Compute", "shape": "job", "phases": c.get("phases", []), "items": [_card(c)]},
           {"id": "store", "label": "Store", "shape": "store", "pointer": s.get("pointer", True), "pointerLabel": s.get("pointerLabel"),
            "items": [_card(s)]},
           {"id": "serve", "label": "Serve", "shape": "api", "items": [_card(sv)]}]
    if sv.get("gateway"):
        out.append({"id": "gateway", "label": "", "shape": "gateway",
                    "items": [{"chip": sv["gateway"], "title": sv.get("gatewayFull") or sv["gateway"]}]})
    out.append({"id": "people", "label": "People", "shape": "screens", "screens": p.get("screens", []), "items": [_card(p)]})
    return out


def architecture(sc):
    """Normalize a 3D scene's `architecture` to {title, subtitle, legend, stations, signals, legacy}.

    Stations run left to right; each has an id, a pill label, a shape, a color and 1-4 items (label cards). The legacy
    form (sources, compute, store, serve, people) converts to the same model, so old storyboards keep working."""
    a = sc.get("architecture") or {}
    legacy = not a.get("stations")
    raw = _legacy_stations(a) if legacy else a["stations"]
    stations = []
    for i, st in enumerate(raw):
        st = dict(st)
        st["id"] = str(st.get("id") or f"s{i + 1}")
        st["shape"] = st.get("shape") if st.get("shape") in SHAPES else "box"
        st["color"] = st.get("color") if st.get("color") in COLORS else SHAPE_COLOR[st["shape"]]
        items = st.get("items") or [_card(st)]
        st["items"] = [dict(x) for x in items if isinstance(x, dict)][:4] or [{}]
        if "label" not in st:
            st["label"] = st["id"].replace("-", " ").replace("_", " ").capitalize()
        stations.append(st)
    signals = []
    for sg in a.get("signals") or []:
        f, t = sg.get("from"), sg.get("to")
        if legacy:
            f, t = LEGACY_SIGNAL.get(f, f), LEGACY_SIGNAL.get(t, t)
        signals.append({**sg, "from": f, "to": t})
    return {"title": a.get("title", "Architecture"), "subtitle": a.get("subtitle", ""), "legend": a.get("legend", ""),
            "stations": stations, "signals": signals[:3], "legacy": legacy}


def focus_ids(focus, arch):
    """A beat's focus as a list of station ids, or ["wide"]; unknown names are returned as-is for validation."""
    ids = {s["id"] for s in arch["stations"]}
    if arch["legacy"] and isinstance(focus, str) and focus in LEGACY_FOCUS:
        return [f for f in LEGACY_FOCUS[focus] if f == "wide" or f in ids]
    if focus in (None, "", "wide"):
        return ["wide"]
    return list(focus) if isinstance(focus, list) else [focus]
