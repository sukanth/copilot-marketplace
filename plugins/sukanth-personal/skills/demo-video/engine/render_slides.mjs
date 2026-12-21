// Renders every slide step in storyboard.json with the house-style template (engine/slides.html).
//   node engine/render_slides.mjs <project> [--scene id]   ->  slides/png/<scene>_<step>.png (3840×2160)
//   node engine/render_slides.mjs <project> --manifest     ->  JSON on stdout: steps and layout issues per slide, no images
// The manifest is how validate.py learns each slide's exact step count before anything is rendered.
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ENGINE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const project = path.resolve(args[0] && !args[0].startsWith('--') ? args[0] : path.join(ENGINE, '..'));
const sb = JSON.parse(fs.readFileSync(path.join(project, 'storyboard.json'), 'utf8'));
const only = args.includes('--scene') ? args[args.indexOf('--scene') + 1] : null;
const manifest = args.includes('--manifest');
const out = path.join(project, 'slides', 'png');

// Layout problems at a slide's final step: text outside the safe area, clipped text, content running into the banner.
function issuesOf(id) {
  const found = [];
  const slide = document.getElementById(id);
  const say = (el) => `"${(el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 70)}"`;
  for (const el of slide.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || el.closest('.hide')) continue;
    const clipped = el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflow !== 'visible';
    if (r.right > 1896 || r.bottom > 1072 || r.left < 24 || clipped) found.push(`outside the safe area: ${say(el)}`);
  }
  const banner = slide.querySelector('.g-banner:not(.hide)');
  if (banner) {
    const top = banner.getBoundingClientRect().top;
    for (const el of slide.querySelectorAll('.body *, .k-grid *, .k-rows *, .st-wrap *, .im *')) {
      const r = el.getBoundingClientRect();
      if (r.height && !el.closest('.hide') && r.bottom > top - 10 && r.top < top) { found.push(`runs into the banner: ${say(el)}`); break; }
    }
  }
  return [...new Set(found)].slice(0, 6);
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: manifest ? 1 : 2 });
  page.on('pageerror', (e) => { console.error('[slides]', e.message); process.exitCode = 1; });
  await page.goto(pathToFileURL(path.join(ENGINE, 'slides.html')).href);
  const missing = await page.evaluate(([data, base]) => window.build(data, base), [sb, pathToFileURL(project).href + '/']);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((i) => (i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))));
  });
  const broken = await page.evaluate(() => [...document.images].filter((i) => !i.naturalWidth).map((i) => decodeURIComponent(i.src.split('/').slice(-2).join('/'))));
  const scenes = sb.scenes.filter((s) => s.kind === 'slide' && (!only || s.id === only));
  const result = { scenes: {}, missingIcons: missing, brokenImages: broken };
  if (!manifest) {
    fs.mkdirSync(out, { recursive: true });
    for (const f of fs.readdirSync(out)) {
      if (f.endsWith('.png') && (!only || f.startsWith(`${only}_`))) fs.rmSync(path.join(out, f));
    }
  }
  for (const sc of scenes) {
    const max = await page.evaluate((id) => window.maxStep(id), sc.id);
    if (!manifest) {
      for (let step = 1; step <= max; step++) {
        await page.evaluate(([id, s]) => window.show(id, s), [sc.id, step]);
        await page.waitForTimeout(40);
        await page.screenshot({ path: path.join(out, `${sc.id}_${step}.png`) });
      }
    } else {
      await page.evaluate(([id, s]) => window.show(id, s), [sc.id, max]);
    }
    const issues = await page.evaluate(issuesOf, sc.id);
    result.scenes[sc.id] = { steps: max, issues };
    if (!manifest) {
      console.log(`slide ${sc.id}: ${max} steps`);
      if (issues.length) console.warn(`  shorten or split it:\n    ${issues.join('\n    ')}`);
    }
  }
  if (manifest) console.log(JSON.stringify(result));
  else {
    if (missing.length) console.warn(`unknown icon names (rendered as dots): ${missing.join(', ')}`);
    if (broken.length) { console.error(`images that failed to load: ${broken.join(', ')}`); process.exitCode = 1; }
  }
} finally {
  await browser.close();
}
