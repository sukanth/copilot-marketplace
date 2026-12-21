// Renders the 3D flow scenes (engine/three/arch.html) frame by frame with headless Chromium.
//   node engine/render_three.mjs <project> [--scene id] [--workers N]   -> three/frames/<scene>/f00000.png …
//   node engine/render_three.mjs <project> --scene id --stills 2,10.5     -> three/stills/<scene>_<t>.png
// Needs three/<scene>.json from `python engine/render.py <project> --cues` and the project's node_modules/three.
// Uses the platform GPU through ANGLE (Metal, Direct3D or Vulkan) when it works, else SwiftShader on the CPU; set
// DEMO_VIDEO_GPU=0 to force SwiftShader. Each worker is its own browser, so frames render in parallel.
import { chromium } from 'playwright';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ENGINE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const ROOT = path.resolve(args[0] && !args[0].startsWith('--') ? args[0] : path.join(ENGINE, '..'));
const arg = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const ORIGIN = 'http://pwv.local';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf' };

const sb = JSON.parse(fs.readFileSync(path.join(ROOT, 'storyboard.json'), 'utf8'));
const scenes = sb.scenes.filter((s) => s.kind === 'three' && (!arg('--scene') || s.id === arg('--scene'))).map((s) => s.id);
if (!scenes.length) { console.log('no 3D scenes'); process.exit(0); }
if (!fs.existsSync(path.join(ROOT, 'node_modules', 'three'))) { console.error('three is not installed: run npm install in the project folder.'); process.exit(1); }

const BASE_ARGS = ['--ignore-gpu-blocklist', '--enable-gpu-rasterization'];
const GPU_ARGS = { darwin: ['--use-angle=metal'], win32: ['--use-angle=d3d11'], linux: ['--use-angle=vulkan', '--enable-features=Vulkan'] }[process.platform] || [];

async function webgl(browser) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(() => {
      const g = document.createElement('canvas').getContext('webgl2');
      const d = g && g.getExtension('WEBGL_debug_renderer_info');
      return g ? (d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'WebGL2') : null;
    });
  } finally { await page.close(); }
}

/** Launch arguments for this machine: the GPU when it gives a real WebGL2 context, else SwiftShader. */
async function chooseArgs() {
  if (GPU_ARGS.length && process.env.DEMO_VIDEO_GPU !== '0') {
    const b = await chromium.launch({ args: [...BASE_ARGS, ...GPU_ARGS] }).catch(() => null);
    const r = b ? await webgl(b).catch(() => null) : null;
    await b?.close();
    if (r && !/swiftshader/i.test(r)) return { launch: [...BASE_ARGS, ...GPU_ARGS], renderer: r };
  }
  return { launch: BASE_ARGS, renderer: 'SwiftShader (CPU)' };
}

async function openPage(browser, id) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (m.type() === 'error') console.error('[3d]', m.text()); });
  page.on('pageerror', (e) => console.error('[3d]', e.message));
  await page.route(`${ORIGIN}/**`, (route) => {
    const rel = decodeURIComponent(new URL(route.request().url()).pathname).replace(/^\/+/, '');
    const file = path.resolve(ROOT, rel);
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await page.goto(`${ORIGIN}/engine/three/arch.html?scene=${encodeURIComponent(id)}`);
  await page.waitForFunction(() => window.ready === true, null, { timeout: 120000 });
  return page;
}

const { launch, renderer } = await chooseArgs();
console.log(`3D renderer: ${renderer}`);
const stills = args.includes('--stills');
const workers = stills ? 1 : Math.max(1, Number(arg('--workers', String(Math.min(8, Math.max(2, Math.floor(os.cpus().length / 2)))))));
const browsers = await Promise.all(Array.from({ length: workers }, () => chromium.launch({ args: launch })));
try {
  for (const id of scenes) {
    const cuesPath = path.join(ROOT, 'three', `${id}.json`);
    if (!fs.existsSync(cuesPath)) throw new Error(`three/${id}.json is missing: run python engine/render.py <project> --cues`);
    if (stills) {
      const page = await openPage(browsers[0], id);
      fs.mkdirSync(path.join(ROOT, 'three', 'stills'), { recursive: true });
      for (const s of arg('--stills', '').split(',').filter(Boolean)) {
        await page.evaluate((t) => window.renderAt(t), Number(s));
        await page.screenshot({ path: path.join(ROOT, 'three', 'stills', `${id}_${s}.png`) });
        console.log(`still ${id} @ ${s}s`);
      }
      await page.close();
      continue;
    }
    const out = path.join(ROOT, 'three', 'frames', id);
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    const pages = await Promise.all(browsers.map((b) => openPage(b, id)));
    const { frames, fps } = await pages[0].evaluate(() => window.sceneInfo);
    const started = Date.now();
    let next = 0, done = 0;
    await Promise.all(pages.map(async (page) => {
      for (;;) {
        const n = next++;
        if (n >= frames) return;
        await page.evaluate((t) => window.renderAt(t), n / fps);
        await page.screenshot({ path: path.join(out, `f${String(n).padStart(5, '0')}.png`) });
        if (++done % 300 === 0) console.log(`${id}: ${done}/${frames} frames`);
      }
    }));
    await Promise.all(pages.map((p) => p.close()));
    // Stamp the frames with the timing they were rendered from, so render.py can refuse stale frames.
    fs.writeFileSync(path.join(out, 'cues.sha1'), crypto.createHash('sha1').update(fs.readFileSync(cuesPath)).digest('hex'));
    console.log(`${id}: rendered ${frames} frames in ${((Date.now() - started) / 1000).toFixed(0)} s with ${workers} workers`);
  }
} finally {
  await Promise.all(browsers.map((b) => b.close()));
}
