// Data-driven 3D flow scene in the house style: window.renderAt(t) draws the frame at scene time t.
// Content and beat timings come from /three/<scene>.json, written by `render.py --cues` with the stations already
// normalized (engine/common.py, architecture()): 2-6 stations left to right, each with a shape, a color and 1-4 items.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const SCENE_ID = new URLSearchParams(location.search).get('scene') || 'arch';
const DATA = await (await fetch(`/three/${encodeURIComponent(SCENE_ID)}.json`)).json();
const A = DATA.architecture || {};
const beats = DATA.beats.map((b) => ({ ...b, focus: Array.isArray(b.focus) && b.focus.length ? b.focus : ['wide'] }));

const W = 1920, H = 1080;
const PALETTE = { blue: [0x2f8fff, '#62b3ff'], cyan: [0x2ec5e6, '#5fd6ef'], violet: [0xa07bf2, '#bba1f4'], green: [0x41cc66, '#66d785'],
  orange: [0xff8a3d, '#ffa553'], teal: [0x27cfc6, '#4fdcd3'], yellow: [0xf2c14e, '#ffd36b'], red: [0xff6b6b, '#ff9a9a'] };
const DARK = { blue: 0x0d2a4f, cyan: 0x0b3340, violet: 0x24164a, green: 0x0b2f1a, orange: 0x3a1b08, teal: 0x0b2e2c, yellow: 0x3a2e08, red: 0x3a0f12 };
const hdr = (hex, k) => new THREE.Color(hex).multiplyScalar(k);
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const ease = (x) => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const md = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
const lines = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(md).join('<br>');

// ── renderer, scene, post ──────────────────────────────────────────────────
const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('gl'), antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(W, H, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x091424);
const camera = new THREE.PerspectiveCamera(36, W / H, 0.1, 500);
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(W, H, { type: THREE.HalfFloatType, samples: 4 }));
composer.addPass(new RenderPass(scene, camera));
composer.addPass(new UnrealBloomPass(new THREE.Vector2(W, H), 0.85, 0.55, 0.92));
composer.addPass(new OutputPass());

scene.add(new THREE.HemisphereLight(0xa9c8ff, 0x08101c, 1.1));
const key = new THREE.DirectionalLight(0xffffff, 1.7); key.position.set(14, 30, 20); scene.add(key);
const rim = new THREE.DirectionalLight(0x5a9cff, 0.9); rim.position.set(-24, 14, -22); scene.add(rim);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(320, 200), new THREE.MeshStandardMaterial({ color: 0x0b1829, roughness: 0.96 }));
ground.rotation.x = -Math.PI / 2; scene.add(ground);
const grid = new THREE.GridHelper(320, 160, 0x1c3a60, 0x12253d);
grid.position.y = 0.01; grid.material.transparent = true; grid.material.opacity = 0.6; scene.add(grid);

function glowEdges(geometry, color, opacity = 0.95, k = 1.6) {
  return new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 28),
    new THREE.LineBasicMaterial({ color: hdr(color, k), transparent: true, opacity, toneMapped: false }));
}
function add(mesh, x, y, z, edgeColor, edgeK, parent = scene) {
  mesh.position.set(x, y, z); parent.add(mesh);
  if (edgeColor !== undefined) { const e = glowEdges(mesh.geometry, edgeColor, 0.95, edgeK); e.position.copy(mesh.position); e.rotation.copy(mesh.rotation); parent.add(e); }
  return mesh;
}
const solid = (color, emissive, ei = 0.3, extra = {}) => new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity: ei, metalness: 0.35, roughness: 0.38, ...extra });
function pedestal(x, z, w, d, color) {
  add(new THREE.Mesh(new RoundedBoxGeometry(w, 0.32, d, 3, 0.14), solid(0x102238, 0x000000, 0, { roughness: 0.7 })), x, 0.16, z, color, 0.9);
}
const slots = (n, pitch) => Array.from({ length: n }, (_, k) => (k - (n - 1) / 2) * pitch);
const basic = (color, k, extra = {}) => new THREE.MeshBasicMaterial({ color: hdr(color, k), toneMapped: false, ...extra });

// ── layout: stations left to right, centered on x = 0 ─────────────────────
const WIDTH = { db: 7.6, job: 7.4, store: 7.0, api: 6.0, gateway: 2.4, screens: 5.6, queue: 6.4, box: 6.0, model: 5.6, user: 4.2, docs: 5.6 };
const ST = (A.stations || []).slice(0, 6).map((s, i) => ({ ...s, index: i, col: PALETTE[s.color] || PALETTE.blue, dark: DARK[s.color] || DARK.blue,
  items: (s.items && s.items.length ? s.items : [{}]).slice(0, 4), w: WIDTH[s.shape] || 6.0 }));
{
  let x = 0;
  ST.forEach((s, i) => {
    if (i > 0) { const p = ST[i - 1]; x += p.w / 2 + (p.shape === 'gateway' || s.shape === 'gateway' ? 1.9 : 4.4) + s.w / 2; }
    s.cx = x;
  });
  const shift = ST.length ? (ST[0].cx - ST[0].w / 2 + ST[ST.length - 1].cx + ST[ST.length - 1].w / 2) / 2 : 0;
  ST.forEach((s) => { s.cx -= shift; });
}

// Each builder adds the station's meshes and sets: ins/outs (path endpoints), anchors (label points), hub (signal
// endpoint), zr (depth range), mats (materials that glow with focus) and optional per-frame state.
const BUILD = {
  db(s) {
    const LAY = { 1: [[0.6, 0.3]], 2: [[0.8, -3.8], [-0.6, 4.2]], 3: [[1.0, -6.4], [-1.4, 0.4], [1.0, 6.9]], 4: [[1.3, -7.8], [-1.4, -2.6], [-1.4, 2.9], [1.3, 8.1]] }[s.items.length];
    const zs = LAY.map((l) => l[1]), z0 = Math.min(...zs), z1 = Math.max(...zs);
    pedestal(s.cx, (z0 + z1) / 2, 7.6, Math.max(6.4, z1 - z0 + 5.3), s.col[0]);
    const second = s.color === 'blue' ? PALETTE.cyan : s.col;
    LAY.forEach(([dx, z], k) => {
      const primary = k === 0, r = primary ? 1.65 : 1.35, h = primary ? 3.1 : 2.5, c = primary ? s.col : second, x = s.cx + dx;
      const layers = 3, gap = 0.12, lh = (h - gap * (layers - 1)) / layers;
      for (let i = 0; i < layers; i++) {
        const m = solid(s.dark, c[0], 0.32); s.mats.push(m);
        add(new THREE.Mesh(new THREE.CylinderGeometry(r, r, lh, 48), m), x, 0.32 + lh / 2 + i * (lh + gap), z, c[0], 1.5);
      }
      add(new THREE.Mesh(new THREE.CylinderGeometry(r * 0.72, r * 0.72, 0.05, 48), basic(c[0], 1.9, { transparent: true, opacity: 0.85 })), x, 0.32 + h + 0.03, z);
      const top = 0.32 + h;
      s.outs.push({ p: V(x + r * 0.6, top - 0.35, z * 0.92), c: c[0] });
      s.ins.push({ p: V(x - r * 0.6, top - 0.35, z * 0.92), c: c[0] });
      s.anchors.push({ p: V(x, top + 0.7, z), css: c[1] });
      if (primary) s.hub = V(x + 0.4, top + 0.2, z);
    });
    s.zr = [z0 - 1.7, z1 + 1.7];
  },
  job(s) {
    const n = s.items.length, k = n > 1 ? 0.72 : 1, zs = slots(n, 6.2 * k);
    pedestal(s.cx, 0, 7.4, Math.max(7.0, zs[n - 1] - zs[0] + 7.0 * k), s.col[0]);
    const names = (s.phases || []).slice(0, 7), np = names.length;
    const span = Math.min(4.0, Math.max(0, np - 1)) * k, pitch = np > 1 ? span / (np - 1) : 0, pw = np > 1 ? Math.min(0.82 * k, pitch * 0.82) : 1.6 * k;
    s.phaseMats = names.map(() => []);
    for (const z of zs) {
      const m = solid(s.dark, s.col[0], 0.28); s.mats.push(m);
      add(new THREE.Mesh(new RoundedBoxGeometry(5.6 * k, 2.5 * k, 5.2 * k, 5, 0.38 * k), m), s.cx, 0.32 + 1.25 * k, z, s.col[0], 1.5);
      for (let i = 0; i < np; i++) {
        const pm = basic(s.col[0], 0.25);
        add(new THREE.Mesh(new RoundedBoxGeometry(pw, 0.24 * k, 3.8 * k, 2, 0.08 * k), pm), s.cx - span / 2 + i * pitch, 0.32 + 2.63 * k, z);
        s.phaseMats[i].push(pm);
      }
      s.ins.push({ p: V(s.cx - 2.9 * k, 1.7 * k, z) });
      s.outs.push({ p: V(s.cx + 2.9 * k, 1.7 * k, z), c: s.col[0] });
      s.anchors.push({ p: V(s.cx, 0.32 + 2.76 * k + 0.8, z), css: s.col[1] });
    }
    s.phaseNames = names;
    s.hub = V(s.cx + 0.8, 3.1 * k, zs[0] - 1.2 * k);
    s.zr = [zs[0] - 2.8 * k, zs[n - 1] + 2.8 * k];
  },
  store(s) {
    const n = s.items.length, k = n > 1 ? 0.72 : 1, zs = slots(n, 5.8 * k), r = 2.35 * k, h = 3.6 * k;
    pedestal(s.cx, 0, 7.0, Math.max(7.0, zs[n - 1] - zs[0] + 7.0 * k), s.col[0]);
    const dh = 0.22 * k, step = 0.44 * k, d0 = 0.32 + 0.2 * k;
    s.stacks = zs.map((z, idx) => {
      add(new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 64, 1, true),
        new THREE.MeshStandardMaterial({ color: 0x0f3b24, emissive: s.col[0], emissiveIntensity: 0.08, transparent: true, opacity: 0.22,
          side: THREE.DoubleSide, depthWrite: false, metalness: 0.1, roughness: 0.2 })), s.cx, 0.32 + h / 2, z, s.col[0], 1.6);
      const geo = new THREE.CylinderGeometry(r - 0.32 * k, r - 0.32 * k, dh, 56), discs = [];
      for (let i = 0; i < 8; i++) {
        const m = solid(s.dark, s.col[0], 0.3);
        const d = new THREE.Mesh(geo, m); d.position.set(s.cx, d0 + i * step + dh / 2, z); scene.add(d);
        const ring = new THREE.Mesh(new THREE.TorusGeometry(r - 0.32 * k, 0.028, 8, 96), basic(s.col[0], 1.5, { transparent: true, opacity: 0.85 }));
        ring.rotation.x = Math.PI / 2; ring.position.y = dh / 2; d.add(ring);
        discs.push({ mesh: d, mat: m });
      }
      s.ins.push({ p: V(s.cx - r - 0.1, 1.9 * k, z) });
      s.outs.push({ p: V(s.cx + r + 0.1, 1.15 * k, z + 0.6 * k), c: s.col[0] });
      s.anchors.push({ p: V(s.cx, 0.32 + h + 0.9, z), css: s.col[1] });
      return { z, discs, base: (i) => d0 + i * step + dh / 2, pointer: idx === 0 && s.pointer !== false };
    });
    if (s.stacks[0].pointer) {
      const g = new THREE.Group();
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.62, 24), basic(s.col[0], 2.6));
      cone.rotation.z = Math.PI / 2; cone.position.x = 0.32; g.add(cone);
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 1.0, 12), basic(s.col[0], 2.0));
      stem.rotation.z = Math.PI / 2; stem.position.x = 1.1; g.add(stem);
      scene.add(g); s.pointerObj = g;
      const pulse = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.0, 64), basic(s.col[0], 2.2, { transparent: true, side: THREE.DoubleSide }));
      pulse.rotation.x = -Math.PI / 2; scene.add(pulse); s.pulse = pulse;
    }
    s.r = r;
    s.hub = V(s.cx, 0.32 + h + 0.3, zs[0] - 1.0 * k);
    s.zr = [zs[0] - r, zs[n - 1] + r];
  },
  api(s) { BUILD.box(s, { w: 4.2, h: 2.3, d: 4.4, ped: [6.0, 6.2], rad: 0.34, ei: 0.28 }); },
  box(s, o = { w: 4.6, h: 2.4, d: 4.6, ped: [6.0, 6.0], rad: 0.36, ei: 0.28 }) {
    const n = s.items.length, k = n > 1 ? 0.72 : 1, zs = slots(n, (o.d + 1.2) * k);
    pedestal(s.cx, 0, o.ped[0], Math.max(o.ped[1], zs[n - 1] - zs[0] + o.ped[1] * k), s.col[0]);
    for (const z of zs) {
      const m = solid(s.dark, s.col[0], o.ei); s.mats.push(m);
      add(new THREE.Mesh(new RoundedBoxGeometry(o.w * k, o.h * k, o.d * k, 5, o.rad * k), m), s.cx, 0.32 + (o.h * k) / 2, z, s.col[0], 1.5);
      s.ins.push({ p: V(s.cx - (o.w * k) / 2 - 0.05, 1.5 * k, z) });
      s.outs.push({ p: V(s.cx + (o.w * k) / 2 + 0.05, 1.6 * k, z), c: s.col[0] });
      s.anchors.push({ p: V(s.cx, 0.32 + o.h * k + 0.7, z), css: s.col[1] });
    }
    s.hub = V(s.cx - 0.6, 0.32 + o.h * k + 0.5, zs[0] - 1.2 * k);
    s.zr = [zs[0] - (o.d * k) / 2, zs[n - 1] + (o.d * k) / 2];
  },
  gateway(s) {
    const m = solid(s.dark, s.col[0], 0.45); s.mats.push(m);
    const g = new THREE.Group(); g.position.set(s.cx, 0.32, 0); g.rotation.y = 0.62; scene.add(g);
    const part = (geo, x, y, z) => { add(new THREE.Mesh(geo, m), x, y, z, s.col[0], 1.4, g); };
    for (const z of [-2.7, 2.7]) part(new RoundedBoxGeometry(0.42, 3.4, 0.42, 2, 0.1), 0, 1.7, z);
    part(new RoundedBoxGeometry(0.5, 0.42, 5.84, 2, 0.1), 0, 3.5, 0);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(5.0, 3.2), basic(s.col[0], 0.9, { transparent: true, opacity: 0.13, side: THREE.DoubleSide, depthWrite: false }));
    glass.rotation.y = Math.PI / 2; glass.position.set(0, 1.7, 0); g.add(glass);
    s.ins.push({ p: V(s.cx - 0.3, 2.0, 0) });
    s.outs.push({ p: V(s.cx + 0.3, 2.0, 0), c: s.col[0] });
    s.anchors.push({ p: V(s.cx, 4.5, 0), css: s.col[1] });
    s.hub = V(s.cx, 3.9, -1.1);
    s.zr = [-3.2, 3.2];
  },
  screens(s) {
    const list = (s.screens && s.screens.length ? s.screens : [{ title: (s.items[0] || {}).title || DATA.name || 'Overview' }]).slice(0, 3);
    const zs = { 1: [0], 2: [-2.3, 2.3], 3: [-4.3, 0, 4.3] }[list.length];
    pedestal(s.cx - 0.2, 0, 5.6, list.length * 4.4 + 0.4, s.col[0]);
    s.screenMats = [];
    list.forEach((sd, i) => {
      const g = new THREE.Group(); g.position.set(s.cx, 0.32, zs[i]); g.rotation.y = -0.42; scene.add(g);
      const frame = new THREE.Mesh(new RoundedBoxGeometry(3.7, 2.35, 0.18, 2, 0.07), solid(0x0b1d2e, s.col[0], 0.2));
      add(frame, 0, 2.35, 0, s.col[0], 1.4, g);
      const mat = new THREE.MeshBasicMaterial({ map: dashboard(sd, i), toneMapped: false });
      const scr = new THREE.Mesh(new THREE.PlaneGeometry(3.45, 2.07), mat); scr.position.set(0, 2.35, 0.1); g.add(scr);
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.2, 0.18), solid(0x0b1d2e, s.col[0], 0.15)); leg.position.y = 0.6; g.add(leg);
      s.screenMats.push(mat);
      s.ins.push({ p: V(s.cx - 1.3, 2.3, zs[i] * 0.97) });
    });
    s.outs.push({ p: V(s.cx + 1.4, 2.3, 0), c: s.col[0] });
    s.anchors.push({ p: V(s.cx, 4.25, zs[0]), css: s.col[1] });
    s.hub = V(s.cx - 0.6, 3.0, -1.2);
    s.zr = [zs[0] - 2.0, zs[zs.length - 1] + 2.0];
  },
  queue(s) {
    const n = s.items.length, k = n > 1 ? 0.72 : 1, zs = slots(n, 4.8 * k);
    pedestal(s.cx, 0, 6.4, Math.max(5.4, zs[n - 1] - zs[0] + 5.4 * k), s.col[0]);
    s.slabs = [];
    for (const z of zs) {
      for (let i = 0; i < 5; i++) {
        const m = solid(s.dark, s.col[0], 0.3); s.mats.push(m); s.slabs.push({ m, i });
        add(new THREE.Mesh(new RoundedBoxGeometry(0.55 * k, 2.2 * k, 3.4 * k, 3, 0.12 * k), m), s.cx + (i - 2) * 0.82 * k, 0.32 + 1.1 * k, z, s.col[0], 1.4);
      }
      s.ins.push({ p: V(s.cx - 2.3 * k, 1.4 * k, z) });
      s.outs.push({ p: V(s.cx + 2.3 * k, 1.4 * k, z), c: s.col[0] });
      s.anchors.push({ p: V(s.cx, 0.32 + 2.2 * k + 0.8, z), css: s.col[1] });
    }
    s.hub = V(s.cx, 3.0 * k, zs[0] - 1.1);
    s.zr = [zs[0] - 1.9 * k, zs[n - 1] + 1.9 * k];
  },
  model(s) {
    const n = s.items.length, k = n > 1 ? 0.72 : 1, zs = slots(n, 4.6 * k);
    pedestal(s.cx, 0, 5.6, Math.max(5.6, zs[n - 1] - zs[0] + 5.6 * k), s.col[0]);
    s.gems = [];
    for (const z of zs) {
      const m = solid(s.dark, s.col[0], 0.45, { flatShading: true, metalness: 0.2, roughness: 0.25 }); s.mats.push(m);
      const gem = add(new THREE.Mesh(new THREE.IcosahedronGeometry(1.55 * k, 0), m), s.cx, 2.5 * k + 0.32, z, s.col[0], 1.8);
      s.gems.push(gem);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1.9 * k, 0.05, 8, 96), basic(s.col[0], 1.6, { transparent: true, opacity: 0.8 }));
      ring.rotation.x = Math.PI / 2; ring.position.set(s.cx, 0.42, z); scene.add(ring);
      s.ins.push({ p: V(s.cx - 1.9 * k, 2.3 * k, z) });
      s.outs.push({ p: V(s.cx + 1.9 * k, 2.3 * k, z), c: s.col[0] });
      s.anchors.push({ p: V(s.cx, 0.32 + 4.3 * k + 0.5, z), css: s.col[1] });
    }
    s.hub = V(s.cx, 4.6 * k, zs[0] - 1.1);
    s.zr = [zs[0] - 2.0 * k, zs[n - 1] + 2.0 * k];
  },
  user(s) {
    const n = s.items.length, zs = slots(n, 2.6);
    pedestal(s.cx, 0, 4.2, Math.max(4.2, zs[n - 1] - zs[0] + 3.4), s.col[0]);
    for (const z of zs) {
      const m = solid(s.dark, s.col[0], 0.35); s.mats.push(m);
      add(new THREE.Mesh(new THREE.CapsuleGeometry(0.55, 0.9, 6, 20), m), s.cx, 0.32 + 1.0, z, s.col[0], 1.2);
      add(new THREE.Mesh(new THREE.SphereGeometry(0.46, 24, 16), m), s.cx, 0.32 + 2.25, z, s.col[0], 1.2);
      s.ins.push({ p: V(s.cx - 0.8, 1.5, z) });
      s.outs.push({ p: V(s.cx + 0.8, 1.5, z), c: s.col[0] });
      s.anchors.push({ p: V(s.cx, 3.45, z), css: s.col[1] });
    }
    s.hub = V(s.cx, 3.2, zs[0] - 1.1);
    s.zr = [zs[0] - 1.2, zs[n - 1] + 1.2];
  },
  docs(s) {
    const n = s.items.length, k = n > 1 ? 0.72 : 1, zs = slots(n, 4.8 * k);
    pedestal(s.cx, 0, 5.6, Math.max(5.6, zs[n - 1] - zs[0] + 5.6 * k), s.col[0]);
    for (const z of zs) {
      for (let i = 0; i < 4; i++) {
        const m = solid(s.dark, s.col[0], 0.3); s.mats.push(m);
        const sheet = new THREE.Mesh(new RoundedBoxGeometry(3.0 * k, 0.12, 3.8 * k, 2, 0.04), m);
        sheet.rotation.y = (i - 1.5) * 0.07;
        add(sheet, s.cx + (i - 1.5) * 0.12, 0.45 + i * 0.26, z, s.col[0], 1.3);
      }
      s.ins.push({ p: V(s.cx - 1.7 * k, 0.95, z) });
      s.outs.push({ p: V(s.cx + 1.7 * k, 0.95, z), c: s.col[0] });
      s.anchors.push({ p: V(s.cx, 2.4, z), css: s.col[1] });
    }
    s.hub = V(s.cx, 2.2, zs[0] - 1.1);
    s.zr = [zs[0] - 2.1 * k, zs[n - 1] + 2.1 * k];
  },
};

// Miniature pages for `screens` stations; use real headline numbers in kpis.
const KPI_COLORS = ['#5fb2ff', '#62d27c', '#ffa44f', '#8a9bb0'];
function dashboard(sd, i) {
  const c = document.createElement('canvas'); c.width = 640; c.height = 384; const g = c.getContext('2d');
  const variant = sd.variant ?? i % 3, kpis = (sd.kpis || []).map(String);
  g.fillStyle = '#0c1a2d'; g.fillRect(0, 0, 640, 384);
  g.fillStyle = '#13304f'; g.fillRect(0, 0, 640, 46);
  g.fillStyle = '#e8f3ff'; g.font = '600 24px Inter, sans-serif'; g.fillText(String(sd.title || '').slice(0, 40), 18, 31);
  const card = (x, y, w, h, col, v) => { g.fillStyle = '#132a45'; g.fillRect(x, y, w, h); g.fillStyle = col; g.fillRect(x, y, 6, h);
    g.fillStyle = '#eaf3ff'; g.font = '700 26px Inter, sans-serif'; g.fillText(v.slice(0, Math.floor(w / 15)), x + 16, y + 40); };
  if (variant === 0) {
    const n = Math.max(1, Math.min(4, kpis.length || 4)), w = (604 - (n - 1) * 12) / n;
    for (let k = 0; k < n; k++) card(18 + k * (w + 12), 62, w, 62, KPI_COLORS[k], kpis[k] || '');
    [1, 0.8, 0.52, 0.3, 0.14].forEach((b, j) => { g.fillStyle = j === 4 ? '#ffa44f' : '#2f8fff'; g.fillRect(28 + j * 118, 330 - 170 * b, 80, 170 * b); });
  } else if (variant === 1) {
    card(18, 62, 296, 62, KPI_COLORS[2], kpis[0] || ''); card(326, 62, 296, 62, KPI_COLORS[3], kpis[1] || '');
    for (let r = 0; r < 6; r++) { g.fillStyle = r % 2 ? '#10243c' : '#132a45'; g.fillRect(18, 142 + r * 38, 604, 34); g.fillStyle = '#4fdcd3'; g.fillRect(30, 154 + r * 38, 120 + (r * 53) % 260, 10); }
  } else {
    for (let r = 0; r < 7; r++) { g.fillStyle = r % 2 ? '#10243c' : '#132a45'; g.fillRect(18, 62 + r * 40, 604, 36); g.fillStyle = r === 2 ? '#ff6b6b' : '#62d27c';
      g.beginPath(); g.arc(40, 80 + r * 40, 8, 0, Math.PI * 2); g.fill(); g.fillStyle = '#9fb4cc'; g.fillRect(60, 75 + r * 40, 200 + (r * 71) % 220, 10); }
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}

await Promise.all([document.fonts.load('600 24px Inter'), document.fonts.load('700 26px Inter')]);
for (const s of ST) {
  Object.assign(s, { ins: [], outs: [], anchors: [], mats: [] });
  (BUILD[s.shape] || BUILD.box)(s);
}

// ── data paths, packets and control arcs ───────────────────────────────────
const paths = [];
function path(pts, color, n, period, groups, radius = 0.055) {
  const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.5);
  const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 96, radius, 8, false), basic(color, 0.85, { transparent: true, opacity: 0.5 }));
  scene.add(tube);
  const mat = basic(color, 3.4, { transparent: true }), trail = basic(color, 2.2, { transparent: true });
  const geo = new THREE.SphereGeometry(0.17, 18, 12);
  const packets = [];
  for (let i = 0; i < n; i++) {
    const head = new THREE.Mesh(geo, mat); scene.add(head);
    const tails = [1, 2, 3].map((k) => { const s = new THREE.Mesh(geo, trail); s.scale.setScalar(1 - k * 0.22); scene.add(s); return s; });
    packets.push({ head, tails, phase: i / n });
  }
  paths.push({ curve, tube, mat, trail, packets, period, groups });
}
const via = (a, b, lift) => { const m = a.clone().lerp(b, 0.5); m.y += lift; return m; };
for (let i = 0; i < ST.length - 1; i++) {
  const a = ST[i], b = ST[i + 1], outs = a.outs, ins = b.ins, pairs = [];
  if (ins.length === 1) outs.forEach((o, k) => pairs.push([o, ins[0], outs.length > 1 ? -1.5 + (3 * k) / (outs.length - 1) : 0, o.c]));
  else if (outs.length === 1) ins.forEach((n, k) => pairs.push([outs[0], n, 0, k === Math.floor(ins.length / 2) ? outs[0].c : b.col[0]]));
  else outs.forEach((o, k) => pairs.push([o, ins[Math.min(k, ins.length - 1)], 0, o.c]));
  for (const [o, n, dz, c] of pairs) {
    const end = n.p.clone(); end.z += dz;
    const dist = o.p.distanceTo(end);
    path([o.p, via(o.p, end, 0.25 + 0.08 * dist), end], c, dist > 9 ? 6 : dist > 5 ? 5 : 4, 2.0 + 0.04 * dist, [a.id, b.id]);
  }
}
const byId = Object.fromEntries(ST.map((s) => [s.id, s]));
const signals = (Array.isArray(A.signals) ? A.signals : []).filter((sg) => byId[sg.from] && byId[sg.to]).slice(0, 3).map((sg, i) => {
  const fs = byId[sg.from], ts = byId[sg.to], from = fs.hub.clone(), to = ts.hub.clone(), dist = from.distanceTo(to);
  const apex = from.clone().lerp(to, 0.5);
  apex.y = Math.max(from.y, to.y) + 1.2 + dist * 0.11; apex.z = -1.0 - dist * 0.12 - i * 0.8;
  const curve = new THREE.CatmullRomCurve3([from, apex, to]);
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(140)),
    new THREE.LineDashedMaterial({ color: hdr(ts.col[0], 1.6), dashSize: 0.5, gapSize: 0.35, toneMapped: false, transparent: true, opacity: 0.55 }));
  line.computeLineDistances(); scene.add(line);
  const pk = new THREE.Mesh(new THREE.SphereGeometry(0.13, 14, 10), basic(ts.col[0], 3, { transparent: true }));
  scene.add(pk);
  return { curve, line, pk, to: ts.id, period: 3.4 + i * 0.8, anchor: curve.getPointAt(0.66), label: sg.label, wide: !!sg.wide, css: ts.col[1] };
});
document.getElementById('hud-h').textContent = A.title || 'Architecture';
document.getElementById('hud-s').textContent = A.subtitle || '';
if (signals.length && A.legend) document.getElementById('legend-sig-t').textContent = A.legend;
else document.getElementById('legend-sig').style.display = 'none';

// ── labels (HTML, projected each frame) ────────────────────────────────────
const host = document.getElementById('labels');
const labels = [];
function label(anchor, groups, compact, full, opts = {}) {
  const el = document.createElement('div'); el.className = 'lab'; host.appendChild(el);
  const c = document.createElement('div'); c.innerHTML = compact; el.appendChild(c);
  const f = document.createElement('div'); f.innerHTML = full || ''; f.style.position = 'absolute'; f.style.left = '50%'; f.style.bottom = '0';
  f.style.transform = 'translateX(-50%)'; el.appendChild(f);
  labels.push({ el, c, f, anchor, groups, opts });
}
const chip = (c, t) => `<div class="chip${/^[\w.\-:/]+$/.test(String(t)) ? ' mono' : ''}" style="--c:${c}">${esc(t)}</div>`;
const card = (c, k, t, m, d) => `<div class="card" style="--c:${c}">${k ? `<div class="k">${esc(k)}</div>` : ''}<div class="t">${esc(t)}</div>${m ? `<div class="m">${esc(m)}</div>` : ''}${d ? `<div class="d">${d}</div>` : ''}</div>`;
for (const s of ST) {
  const phaseRow = (s.phaseNames || []).map((p, i) => `<span data-ph="${s.index}-${i}">${i + 1} ${esc(p)}</span>`).join('<span style="opacity:.4"> › </span>');
  s.items.forEach((it, k) => {
    const a = s.anchors[Math.min(k, s.anchors.length - 1)];
    const name = it.chip || it.title || s.label || s.id, title = it.title || it.chip || s.label || s.id;
    const body = [k === 0 ? phaseRow : '', lines(it.lines)].filter(Boolean).join('<br>');
    label(a.p, [s.id], chip(a.css, name), card(a.css, it.kicker || s.label || '', title, it.resource || '', body));
  });
}
for (const sg of signals) {
  if (sg.label) label(sg.anchor.clone().add(V(0, 0.45, 0)), [sg.to], `<div class="note" style="--c:${sg.css}">${esc(sg.label)}</div>`, '', { hideWide: !sg.wide });
}
const pointerLabels = ST.filter((s) => s.pointerObj).map((s) => {
  const el = document.createElement('div'); el.className = 'lab';
  el.innerHTML = `<div class="note" style="--c:${s.col[1]}">${esc(s.pointerLabel || 'current snapshot')}</div>`; host.appendChild(el);
  return { el, s };
});

const pills = ST.filter((s) => s.label).map((s, i) => {
  const d = document.createElement('div'); d.textContent = `${i + 1} ${s.label}`; d.style.setProperty('--c', s.col[1]);
  document.getElementById('steps').appendChild(d); return { d, id: s.id };
});

// ── cameras and the timeline ───────────────────────────────────────────────
const isWide = (F) => F.length === 1 && F[0] === 'wide';
const inF = (F, groups) => F.some((f) => groups.includes(f));
const CAMS = {};
function camFor(F) {
  const keyF = F.join('|');
  if (CAMS[keyF]) return CAMS[keyF];
  const sel = isWide(F) ? ST : ST.filter((s) => F.includes(s.id));
  const list = sel.length ? sel : ST;
  const x0 = Math.min(...list.map((s) => s.cx - s.w / 2)), x1 = Math.max(...list.map((s) => s.cx + s.w / 2));
  const z0 = Math.min(...list.map((s) => s.zr[0])), z1 = Math.max(...list.map((s) => s.zr[1]));
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  let cam;
  if (isWide(F)) {
    const d = Math.max(26, 0.92 * (x1 - x0 + 4), 1.6 * (z1 - z0));
    cam = { tgt: V(cx, 2.6, 0.2), pos: V(cx, 2.6, 0.2).add(V(0, 0.47, 0.88).normalize().multiplyScalar(d)) };
  } else {
    const ext = Math.max(x1 - x0, 0.8 * (z1 - z0)), d = 16 + 0.8 * ext;
    const tgt = V(cx + 0.8, 1.8, cz + 0.3);
    cam = { tgt, pos: tgt.clone().add(V(0.21, 0.46, 0.86).normalize().multiplyScalar(d)) };
  }
  CAMS[keyF] = cam;
  return cam;
}
{
  const wd = camFor(['wide']).pos.distanceTo(camFor(['wide']).tgt);
  scene.fog = new THREE.Fog(0x091424, Math.max(55, wd * 1.05), Math.max(120, wd * 2.3));
}
const cueOf = (id) => beats.find((b) => !isWide(b.focus) && b.focus.includes(id));
function state(t) {
  let k = 0;
  for (let i = 0; i < beats.length; i++) if (t >= beats[i].start) k = i;
  const cur = beats[k], prev = k > 0 ? beats[k - 1].focus : ['wide'];
  return { k, cur: cur.focus, prev, p: k === 0 ? 1 : ease((t - cur.start) / 1.7) };
}
function setCamera(t, st) {
  const a = camFor(st.prev), b = camFor(st.cur);
  const pos = a.pos.clone().lerp(b.pos, st.p), tgt = a.tgt.clone().lerp(b.tgt, st.p);
  if (st.k === 0) pos.lerp(tgt, -0.1 * (1 - ease(t / beats[0].end)));
  const ang = 0.07 * Math.sin(t * 0.33) + 0.05 * Math.sin(t * 0.13);
  camera.position.copy(tgt).add(pos.clone().sub(tgt).applyAxisAngle(V(0, 1, 0), ang));
  camera.lookAt(tgt);
  camera.updateMatrixWorld();
}
const weightOf = (F, groups, wideW) => (isWide(F) ? wideW : inF(F, groups) ? 1 : 0.32);
const weight = (groups, st, wideW = 1) => { const a = weightOf(st.prev, groups, wideW); return a + (weightOf(st.cur, groups, wideW) - a) * st.p; };

function update(t) {
  const st = state(t);
  setCamera(t, st);
  for (const p of paths) {
    const w = weight(p.groups, st, 0.85);
    p.mat.opacity = clamp(w); p.trail.opacity = clamp(w) * 0.5; p.tube.material.opacity = 0.25 + 0.35 * clamp(w);
    for (const pk of p.packets) {
      const u = (t / p.period + pk.phase) % 1;
      pk.head.position.copy(p.curve.getPointAt(u));
      pk.tails.forEach((s, j) => s.position.copy(p.curve.getPointAt(Math.max(0, u - 0.022 * (j + 1)))));
      const fade = clamp(u / 0.06) * clamp((1 - u) / 0.06);
      pk.head.scale.setScalar(0.35 + 0.65 * fade);
      pk.tails.forEach((s, j) => s.scale.setScalar((0.35 + 0.65 * fade) * (1 - (j + 1) * 0.22)));
    }
  }
  for (const sg of signals) {
    const w = weight([sg.to], st, sg.wide ? 0.6 : 0.35);
    sg.line.material.opacity = 0.2 + 0.55 * w;
    sg.pk.position.copy(sg.curve.getPointAt((t / sg.period) % 1)); sg.pk.material.opacity = 0.3 + 0.7 * w;
  }
  for (const s of ST) {
    const w = weight([s.id], st, 0.7);
    for (const m of s.mats) m.emissiveIntensity = 0.16 + 0.32 * w;
    if (s.phaseMats && s.phaseMats.length) {
      const c = cueOf(s.id), n = s.phaseMats.length;
      const jl = c ? (t - c.at) / Math.max(1, c.end - c.at - 0.6) : -1;
      const idx = jl < 0 ? -1 : Math.min(n - 1, Math.floor(jl * n)), done = c ? t > c.end : true;
      s.phaseMats.forEach((ms, i) => {
        let k = c ? 0.22 : 0.6;
        if (c && (done || i < idx)) k = 1.0; else if (i === idx) k = 2.2 + 0.6 * Math.sin(t * 9);
        for (const m of ms) m.color.copy(hdr(s.col[0], k));
      });
      document.querySelectorAll(`[data-ph^="${s.index}-"]`).forEach((el) => {
        const i = Number(el.dataset.ph.split('-')[1]), on = done || i <= idx;
        el.style.color = i === idx && !done ? '#ffffff' : on ? '#e6ddfb' : '#7f8ea3';
        el.style.fontWeight = i === idx && !done ? '800' : '600';
      });
    }
    if (s.stacks) {
      const c = cueOf(s.id), ls = c ? t - c.at : -1;
      const land = ease((ls - 0.2) / 1.3), move = ease((ls - 1.7) / 0.9);
      for (const sk of s.stacks) {
        sk.discs.forEach((d, i) => {
          if (i < 6) { d.mesh.visible = true; d.mesh.position.y = sk.base(i); d.mat.emissiveIntensity = 0.12 + 0.05 * i + (ls < 0 && i === 5 && c ? 0.35 : 0); }
          else if (i === 6 && c) {
            d.mesh.visible = ls > 0.2;
            d.mesh.position.y = sk.base(i) + (1 - land) * 3.2;
            d.mat.emissiveIntensity = 0.3 + 1.1 * clamp(1 - Math.abs(ls - 1.5) / 1.5);
          } else d.mesh.visible = false;
        });
      }
      if (s.pointerObj) {
        const sk = s.stacks[0], y6 = sk.base(5), y7 = sk.base(6);
        s.pointerObj.position.set(s.cx + s.r - 0.3, y6 + (y7 - y6) * (ls > 0 ? move : 0), sk.z - 1.1);
        const pl = ls - 2.6; s.pulse.visible = !!c && pl > 0 && pl < 1.2;
        if (s.pulse.visible) { const k = 1 + pl * 2.2; s.pulse.scale.set(k, k, k); s.pulse.position.set(s.cx, y7, sk.z); s.pulse.material.opacity = 1 - pl / 1.2; }
      }
    }
    if (s.screenMats) for (const m of s.screenMats) m.color.setScalar(0.55 + 0.75 * weight([s.id], st, 0.75));
    if (s.gems) s.gems.forEach((g, i) => { g.rotation.y = t * 0.45 + i; g.rotation.x = 0.35 + 0.1 * Math.sin(t * 0.7 + i); });
    if (s.slabs) {
      const on = weight([s.id], st, 0.4);
      for (const sl of s.slabs) sl.m.emissiveIntensity = 0.16 + 0.32 * on + 0.5 * on * Math.max(0, Math.sin(t * 3.2 - sl.i * 0.9));
    }
  }
  for (const p of pills) p.d.classList.toggle('on', (inF(st.cur, [p.id]) && st.p > 0.5) || (inF(st.prev, [p.id]) && st.p <= 0.5));
  return st;
}

function placeLabels(st) {
  const proj = (v) => { const p = v.clone().project(camera); return [(p.x + 1) / 2 * W, (1 - p.y) / 2 * H, p.z]; };
  const mix = (fn) => fn(st.prev) + (fn(st.cur) - fn(st.prev)) * st.p;
  for (const L of labels) {
    const [x, y, z] = proj(L.anchor);
    L.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
    const full = L.f.innerHTML ? mix((F) => (!isWide(F) && inF(F, L.groups) ? 1 : 0)) : 0;
    const base = mix((F) => (isWide(F) ? (L.opts.hideWide ? 0 : 1) : inF(F, L.groups) ? 1 : 0));
    L.c.style.opacity = (base * (1 - full)).toFixed(3);
    L.f.style.opacity = full.toFixed(3);
    L.el.style.display = z > 1 ? 'none' : 'block';
  }
  for (const { el, s } of pointerLabels) {
    const [px, py] = proj(s.pointerObj.position.clone().add(V(1.75, 0.05, 0)));
    el.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px) translate(0, -50%)`;
    el.style.opacity = mix((F) => (!isWide(F) && F.includes(s.id) ? 1 : 0)).toFixed(3);
  }
}

window.renderAt = (t) => { const st = update(t); composer.render(); placeLabels(st); return true; };
window.sceneInfo = { duration: DATA.duration, fps: DATA.fps, frames: Math.ceil(DATA.duration * DATA.fps) + 1 };
await document.fonts.ready;
window.renderAt(0);
window.ready = true;
