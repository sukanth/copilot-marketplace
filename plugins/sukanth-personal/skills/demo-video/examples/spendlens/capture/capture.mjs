// Captures the fictional SpendLens mock (mock/index.html) for the skill's example and smoke test.
// Run: node capture/capture.mjs   ->  capture/shots/ov.png, ovOpen.png and meta.json
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openSession } from '../engine/capture_lib.mjs';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const s = await openSession({ project: PROJECT, mask: ['[data-testid="account-menu"]'] });
const { page } = s;
await page.goto(pathToFileURL(path.join(PROJECT, 'mock', 'index.html')).href);
await page.getByRole('heading', { name: 'Spend drift detection' }).waitFor();

// Boxes for every element the storyboard frames, highlights or clicks (same body for both states).
const BOXES = `
  const b = { header: bb(one('header')), nav: bb(one('nav')), fresh: bb(one('section.fresh')),
    title: union(bb(one('h1')), bb(one('main > .sub'))), lookup: bb(one('[role=search]')),
    filters: union(...all('.sel').map((e) => bb(e))), tools: bb(one('.tools')), cards: bb(one('ul.cards')) };
  b.top = union(b.header, b.title, b.fresh);
  all('ul.cards > li').forEach((li, i) => { b['card' + i] = bb(li); });
  const wf = section('From budgeted purchases to a comparison');
  b.wf = bb(wf, 8);
  all('table.wf tbody tr').forEach((tr, i) => { b['wf' + i] = bb(tr); });
  const rk = section('Budgets');
  b.rank = bb(rk, 8);
  b.rankHead = union(bb(rk.querySelector('h2')), bb(rk.querySelector('.sub')));
  const t = tableBy('Budgets, ranked by review priority');
  b.colVendors = col(t, 1, 3); b.colRisk = col(t, 2, 3); b.colOutcomes = col(t, 3, 3);
  const r0 = one('#r0');
  b.row0 = bb(r0); b.row0Toggle = bb(r0.querySelector('button')); b.rec0 = bb(r0.querySelector('.rec'), 4);
  if (!one('#ev').hidden) {
    b.evidence = bb(one('#ev .evp')); b.evA = bb(one('#evA')); b.evO = bb(one('#evO')); b.evR = bb(one('#evR'));
  }
  return b;
`;
await s.shot('ov', BOXES);
await page.getByRole('button', { name: 'Purchases' }).click();
await s.shot('ovOpen', BOXES);
await s.close();
