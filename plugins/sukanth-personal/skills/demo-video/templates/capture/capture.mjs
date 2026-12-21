// Captures every screen state the storyboard shows, as full-page 2× shots with element boxes.
// Run: node capture/capture.mjs   ->  capture/shots/<name>.png and capture/shots/meta.json
// Keep only the sources this video uses; each one writes a shot with named boxes for the storyboard's cam, hl and click.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSession } from '../engine/capture_lib.mjs';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const s = await openSession({
  project: PROJECT,
  // Live sites with sign-in: once, run `npx playwright codegen --save-storage=capture/auth.json <url>`, sign in by
  // hand and close the window. capture/auth.json holds session cookies: never commit or share it.
  storageState: path.join(PROJECT, 'capture', 'auth.json'),
  mask: [], // CSS selectors for anything showing people's names or emails, e.g. '[data-testid="account-menu"]'
});
const { page } = s;

// ── A web page (live, local or static). Pin the data snapshot if the API reports one:
// s.pinSnapshot('/api/', (json) => json?.snapshotId);
// await page.goto('https://example.com/app', { waitUntil: 'domcontentloaded' });
// await page.getByRole('heading', { name: 'Overview' }).waitFor({ timeout: 90000 });
// Helpers inside the boxes body: bb(el, pad), union(...), one(sel), all(sel), heading(text), section(heading text),
// button(name), link(name), testid(id), textBox(text, sel), withBorder(el), tableBy(caption), col(table, index, rows).
// await s.shot('overview', `return { nav: bb(one('nav')), title: bb(heading('Overview')) };`);
// A post-click state is its own shot; the video animates the click between the two:
// await page.getByRole('button', { name: 'Details' }).click();
// await s.shot('details', `return { panel: bb(section('Details')) };`);

// ── A terminal transcript you supply (real output you ran and approved; nothing runs here). Boxes: cmd0, out0, entry0
// and marks (the first line containing the text):
// await s.terminal('cli', [{ cmd: 'tool --version', out: 'tool 1.2.0' }], { title: 'bash', marks: { version: '1.2.0' } });

// ── Code or a diff from the project folder. Boxes: line<n> and marks ([first, last] lines, or text):
// await s.code('change', { file: 'assets/change.diff', title: 'retry.ts', marks: { fix: [12, 18] } });

// ── An image inside the project (screenshot of any app, diagram, chart). Boxes in the image's own pixels:
// await s.image('diagram', 'assets/diagram.png', { boxes: { api: [820, 140, 360, 220] } });

await s.close();
