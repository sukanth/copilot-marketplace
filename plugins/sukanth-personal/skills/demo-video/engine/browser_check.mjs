// Preflight: confirms Playwright's Chromium launches and can create a WebGL2 context (the 3D scene needs it).
import { chromium } from 'playwright';

const browser = await chromium.launch({ args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization'] });
try {
  const page = await browser.newPage();
  const info = await page.evaluate(() => {
    const g = document.createElement('canvas').getContext('webgl2');
    if (!g) return null;
    const d = g.getExtension('WEBGL_debug_renderer_info');
    return d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'WebGL2';
  });
  console.log(JSON.stringify({ chromium: browser.version(), webgl2: info }));
  if (!info) process.exitCode = 2;
} finally {
  await browser.close();
}
