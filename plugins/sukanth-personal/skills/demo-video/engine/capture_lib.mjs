// Capture helpers. A project's capture/capture.mjs imports this file and describes each screen state; the library keeps
// every capture consistent: 1600×900 CSS px at 2×, light theme, full-page shots, element boxes in document CSS px, a
// pinned data snapshot and personal data kept out of frame.
//
// Sources, all producing the same shot + boxes (so the camera, spotlight, labels and clicks work on every one):
//   s.shot(name, boxesBody)                  the current page (a live or local web app)
//   s.terminal(name, entries, opts)          a light terminal showing supplied {cmd, out} transcripts (never runs them)
//   s.code(name, opts)                       a code or diff excerpt with line numbers and syntax colors
//   s.image(name, file, opts)                an existing image: screenshot of any app, diagram, chart
//   s.html(name, html, boxesBody)            any other HTML you generate (rendered markdown, a table, a chart page)
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VIEWPORT = { width: 1600, height: 900 };
export const DSF = 2;
const ENGINE = path.dirname(fileURLToPath(import.meta.url));
const LOCAL = 'http://demo-video.local';
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ttf': 'font/ttf' };

// Functions available inside every boxes() body. bb(el, pad) returns {x, y, w, h} in document CSS px.
export const HELPERS = `
  const bb = (el, pad = 0) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + scrollX - pad, y: r.y + scrollY - pad, w: r.width + 2 * pad, h: r.height + 2 * pad }; };
  const union = (...bs) => { bs = bs.filter(Boolean); if (!bs.length) return null; const x = Math.min(...bs.map(b => b.x)), y = Math.min(...bs.map(b => b.y)); return { x, y, w: Math.max(...bs.map(b => b.x + b.w)) - x, h: Math.max(...bs.map(b => b.y + b.h)) - y }; };
  const all = (s, root = document) => [...root.querySelectorAll(s)];
  const one = (s, root = document) => root.querySelector(s);
  const txt = (el) => (el?.textContent || '').replace(/\\s+/g, ' ').trim();
  const heading = (t) => all('h1,h2,h3,h4').find(h => txt(h) === t);
  const section = (t) => heading(t)?.closest('section,[role=region],article') || heading(t)?.parentElement;
  const button = (n, root = document) => all('button,[role=button]', root).find(b => txt(b) === n || b.getAttribute('aria-label') === n);
  const link = (n, root = document) => all('a,[role=link],[role=tab]', root).find(a => txt(a) === n || txt(a).startsWith(n));
  const testid = (id) => one('[data-testid="' + id + '"]');
  const withBorder = (el) => { while (el && el !== document.body) { const cs = getComputedStyle(el); if (parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none') return el; el = el.parentElement; } return null; };
  const tableBy = (t) => all('table').find(tb => (tb.getAttribute('aria-label') || tb.querySelector('caption')?.textContent || '').includes(t));
  const col = (table, i, rows = 3) => { const head = table.querySelector('thead tr')?.children[i]; const body = all(':scope > tbody > tr', table).filter(r => r.children.length > i).slice(0, rows).map(r => r.children[i]); return union(bb(head), ...body.map(c => bb(c))); };
  const textBox = (t, sel = '*') => { const el = all(sel).filter(e => txt(e).includes(t)).sort((a, b) => txt(a).length - txt(b).length)[0]; return bb(el); };
`;

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const PAGE_CSS = `
@font-face{font-family:Inter;src:url(/engine/fonts/InterVariable.ttf);font-weight:100 900}
@font-face{font-family:"JetBrains Mono";src:url(/engine/fonts/JetBrainsMono-Variable.ttf);font-weight:100 800}
*{box-sizing:border-box} html,body{margin:0;background:#eef2f7;color:#1f2933;font-family:Inter,sans-serif;-webkit-font-smoothing:antialiased}
.page{min-height:900px;padding:44px 56px;display:flex;flex-direction:column;align-items:center;justify-content:center}
.win{width:fit-content;min-width:900px;max-width:1488px;background:#fff;border:1px solid #d5dce5;border-radius:14px;box-shadow:0 10px 34px rgba(15,35,60,.12);overflow:hidden}
.bar{display:flex;align-items:center;gap:8px;height:44px;padding:0 18px;background:#f4f6f9;border-bottom:1px solid #e1e6ed;font-size:16px;color:#57667a;font-weight:600}
.bar i{width:13px;height:13px;border-radius:50%;background:#d9dee6} .bar i:nth-child(1){background:#ff6159} .bar i:nth-child(2){background:#ffbd2e} .bar i:nth-child(3){background:#28c941}
.bar span{margin-left:12px;font-family:"JetBrains Mono",monospace;font-weight:500}
.mono{font-family:"JetBrains Mono",monospace;font-size:21px;line-height:1.58}
.scr{padding:20px 26px 26px}
.entry+.entry{margin-top:14px}
.cmd{font-weight:650;color:#0b1f33;white-space:pre-wrap;word-break:break-all} .cmd .pr{color:#1f7fd6;font-weight:700}
.ln{white-space:pre-wrap;word-break:break-word;color:#334155;min-height:1.58em}
.ln.ok{color:#1a7f37} .ln.bad{color:#cf222e} .ln.warn{color:#9a6700} .ln.info{color:#0550ae} .ln.dim{color:#7b8794}
.code .row{display:flex} .code .n{width:68px;flex:none;text-align:right;padding-right:20px;color:#9aa6b5;user-select:none}
.code .c{white-space:pre;flex:1;min-width:0;overflow:hidden;color:#1f2933;padding-right:16px}
.code{padding:14px 0 18px}
.code .row.add{background:#e6ffec} .code .row.add .n{color:#1a7f37} .code .row.del{background:#ffebe9} .code .row.del .n{color:#cf222e}
.code .row.hunk{background:#ddf4ff;color:#0550ae}
.k{color:#cf222e} .s{color:#0a3069} .m{color:#6e7781;font-style:italic} .d{color:#0550ae}
`;
const page = (body) => `<!doctype html><html><head><meta charset="utf-8"><style>${PAGE_CSS}</style></head><body>${body}</body></html>`;

// Minimal per-line syntax colors: comments, strings, numbers and keywords. Good enough for short, readable excerpts.
const KW = new Set(('abstract as async await break case catch class const continue def default defer del delete do elif else enum '
  + 'except export extends false final finally fn for from func function go if impl import in interface is lambda let match '
  + 'module mut namespace new nil None null of or package pass private protected pub public raise readonly return select '
  + 'self static struct super switch this throw throws true True False try type typeof use using var void when where while '
  + 'with yield param resource output module targetScope').split(' '));
const COMMENT = { hash: /^(py|sh|bash|zsh|yaml|yml|toml|ps1|psm1|rb|r|conf|ini|dockerfile|make|mk|tf|properties)$/, dash: /^(sql)$/ };
function highlight(line, lang) {
  const hash = COMMENT.hash.test(lang), dash = COMMENT.dash.test(lang), slash = !hash && !dash;
  const re = new RegExp([slash ? '(\\/\\/.*$)' : hash ? '((?:^|\\s)#.*$)' : '(--.*$)',
    '("(?:[^"\\\\]|\\\\.)*"|\'(?:[^\'\\\\]|\\\\.)*\'|`(?:[^`\\\\]|\\\\.)*`)', '(\\b\\d[\\d_.]*\\b)', '([A-Za-z_][\\w]*)'].join('|'), 'g');
  let out = '', at = 0, m;
  while ((m = re.exec(line))) {
    out += esc(line.slice(at, m.index));
    if (m[1]) out += `<span class="m">${esc(m[1])}</span>`;
    else if (m[2]) out += `<span class="s">${esc(m[2])}</span>`;
    else if (m[3]) out += `<span class="d">${esc(m[3])}</span>`;
    else out += KW.has(m[4]) ? `<span class="k">${esc(m[4])}</span>` : esc(m[4]);
    at = m.index + m[0].length;
    if (!m[0].length) re.lastIndex++;
  }
  return out + esc(line.slice(at));
}
const toneOf = (l) => (/^\s*(✓|✔|PASS|ok\b|OK\b|success)/i.test(l) ? 'ok' : /^\s*(✗|✘|FAIL|error|ERR!|fatal)/i.test(l) ? 'bad'
  : /^\s*(!|warn|warning)/i.test(l) ? 'warn' : /^\s*(↻|→|info\b)/i.test(l) ? 'info' : '');

/**
 * Opens a browser session with the house capture settings.
 *   storageState: a Playwright storage-state file from a one-time interactive sign-in (never commit it)
 *   setup(context): optional hook for products that need custom sign-in (headers, tokens, cookies)
 *   mask: CSS selectors blurred in every shot (account menus, people's names, emails)
 */
export async function openSession({ project, storageState, setup, mask = [], locale = 'en-US', timezoneId } = {}) {
  const root = path.resolve(project);
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: VIEWPORT, deviceScaleFactor: DSF, colorScheme: 'light', locale,
    timezoneId: timezoneId || Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(storageState && fs.existsSync(storageState) ? { storageState } : {}),
  });
  if (setup) await setup(context);
  const generated = new Map();
  // Local pages and files are served from a private origin that never reaches the network.
  await context.route(`${LOCAL}/**`, (route) => {
    const rel = decodeURIComponent(new URL(route.request().url()).pathname);
    if (generated.has(rel)) return route.fulfill({ status: 200, contentType: 'text/html', body: generated.get(rel) });
    const base = rel.startsWith('/engine/') ? ENGINE : root;
    const file = path.resolve(base, rel.replace(/^\/(engine|project)\//, ''));
    if (!(file + path.sep).startsWith(base + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({ status: 200, contentType: TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', body: fs.readFileSync(file) });
  });
  const pg = await context.newPage();
  const shotsDir = path.join(root, 'capture', 'shots');
  fs.mkdirSync(shotsDir, { recursive: true });
  const meta = { capturedAt: new Date().toISOString(), viewport: VIEWPORT, dsf: DSF, snapshot: null, shots: {} };
  const snapshots = new Set();
  const maskCss = mask.length ? `${mask.join(',')}{filter:blur(9px)!important}` : '';
  const projectUrl = (file) => {
    const abs = path.resolve(root, file);
    if (!abs.startsWith(root + path.sep)) throw new Error(`${file} must be inside the project folder (copy it in first)`);
    return `${LOCAL}/project/${path.relative(root, abs).split(path.sep).map(encodeURIComponent).join('/')}`;
  };
  async function showLocal(name, html) {
    const route = `/__page__/${encodeURIComponent(name)}.html`;
    generated.set(route, html);
    await pg.goto(LOCAL + route);
    await pg.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((i) => (i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))));
    });
  }

  const s = {
    browser, context, page: pg, meta,
    /** Wait for the page to be quiet, then scroll to the top and remove focus rings. */
    async settle(ms = 1500) {
      await pg.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
      await pg.waitForTimeout(ms);
      if (maskCss) await pg.addStyleTag({ content: maskCss });
      await pg.evaluate(() => { window.scrollTo(0, 0); document.activeElement?.blur?.(); });
      await pg.waitForTimeout(300);
    },
    /** Evaluate a function body that returns { name: box } using HELPERS. */
    async boxes(body) {
      return pg.evaluate(`(() => { ${HELPERS}; ${body} })()`);
    },
    /** Full-page screenshot of the current page plus element boxes: capture/shots/<name>.png and meta.json. */
    async shot(name, body = 'return {};', { settleMs = 1500 } = {}) {
      await s.settle(settleMs);
      const b = await s.boxes(body);
      const size = await pg.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
      await pg.screenshot({ path: path.join(shotsDir, `${name}.png`), fullPage: true, animations: 'disabled', caret: 'hide' });
      const u = new URL(pg.url());
      meta.shots[name] = { url: u.origin === LOCAL ? `local:${name}` : u.pathname + u.search, size, boxes: b };
      const missing = Object.entries(b).filter(([, v]) => !v).map(([k]) => k);
      console.log(`shot ${name}: ${Object.keys(b).length} boxes${missing.length ? '  MISSING: ' + missing.join(', ') : ''}`);
      if (missing.length) process.exitCode = 1;
      return b;
    },
    /**
     * A terminal window showing a transcript you supply: entries [{ cmd, out }] (out: a string or lines). Nothing runs.
     * Boxes (hugging the text): term, entry<i>, cmd<i>, out<i>, plus marks { name: 'text' } -> the first line containing it.
     */
    async terminal(name, entries, { title = 'Terminal', prompt = '$', marks = {} } = {}) {
      const body = entries.map((e, i) => {
        const outLines = (Array.isArray(e.out) ? e.out : String(e.out ?? '').replace(/\n$/, '').split('\n')).filter((l, j, a) => a.length > 1 || l !== '');
        return `<div class="entry" id="entry${i}">${e.cmd != null ? `<div class="cmd" id="cmd${i}"><span><span class="pr">${esc(e.prompt ?? prompt)}</span> ${esc(e.cmd)}</span></div>` : ''}`
          + `<div class="out" id="out${i}">${outLines.map((l) => `<div class="ln ${toneOf(l)}"><span>${esc(l)}</span></div>`).join('')}</div></div>`;
      }).join('');
      await showLocal(name, page(`<div class="page"><div class="win" id="term"><div class="bar"><i></i><i></i><i></i><span>${esc(title)}</span></div><div class="scr mono">${body}</div></div></div>`));
      // Boxes hug the text of each line, so a highlight frames what is said rather than the whole row.
      return s.shot(name, `const b = { term: bb(one('#term')) };
        all('.entry').forEach((e, i) => {
          const cmd = bb(one('#cmd' + i + ' > span'), 6), out = union(...all('#out' + i + ' .ln > span').filter((x) => x.textContent).map((x) => bb(x, 6)));
          if (cmd) b['cmd' + i] = cmd;
          if (out) b['out' + i] = out;
          b['entry' + i] = union(cmd, out);
        });
        const marks = ${JSON.stringify(marks)};
        for (const [k, t] of Object.entries(marks)) b[k] = bb(all('.cmd > span, .ln > span').find((l) => l.textContent.includes(t)), 6);
        return b;`, { settleMs: 200 });
    },
    /**
     * A code or diff excerpt: { file (project-relative) | text, from, to, title, language, diff, marks }.
     * Boxes: code, line<n> (file line numbers), and marks { name: [first, last] | 'text' }.
     */
    async code(name, { file, text, from = 1, to, title, language, diff, marks = {} } = {}) {
      const src = text ?? fs.readFileSync(path.resolve(root, file), 'utf8');
      const all = src.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
      const last = Math.min(all.length, to || all.length);
      const lang = (language || path.extname(file || '').slice(1) || '').toLowerCase();
      const isDiff = diff ?? /^(diff|patch)$/.test(lang);
      const rows = all.slice(from - 1, last).map((l, i) => {
        const n = from + i, cls = isDiff ? (l.startsWith('+') && !l.startsWith('+++') ? 'add' : l.startsWith('-') && !l.startsWith('---') ? 'del' : l.startsWith('@@') ? 'hunk' : '') : '';
        return `<div class="row ${cls}" id="line${n}"><span class="n">${n}</span><span class="c">${isDiff ? esc(l) : highlight(l, lang)}</span></div>`;
      }).join('');
      const head = esc(title || (file ? `${file}${to || from > 1 ? ` · lines ${from}–${last}` : ''}` : 'Code'));
      await showLocal(name, page(`<div class="page"><div class="win" id="code"><div class="bar"><i></i><i></i><i></i><span>${head}</span></div><div class="code mono">${rows}</div></div></div>`));
      return s.shot(name, `const b = { code: bb(one('#code')) };
        all('.row').forEach((r) => { b[r.id] = bb(r); });
        const marks = ${JSON.stringify(marks)};
        for (const [k, v] of Object.entries(marks)) b[k] = Array.isArray(v)
          ? union(...all('.row').filter((r) => { const n = +r.id.slice(4); return n >= v[0] && n <= v[1]; }).map((r) => bb(r)))
          : bb(all('.row').find((r) => r.textContent.includes(v)));
        return b;`, { settleMs: 200 });
    },
    /**
     * An existing image inside the project (screenshot, diagram, chart), fitted to the 1600 px page width.
     * boxes: { name: [x, y, w, h] } in the image's own pixels; the library converts them. Also returns box 'image'.
     */
    async image(name, file, { boxes = {} } = {}) {
      await showLocal(name, page(`<img id="img" src="${projectUrl(file)}" style="display:block;width:${VIEWPORT.width}px">`));
      const natural = await pg.evaluate(() => { const i = document.getElementById('img'); return { w: i.naturalWidth, h: i.naturalHeight }; });
      if (!natural.w) throw new Error(`image ${file} did not load`);
      if (natural.w < VIEWPORT.width * 1.5) console.warn(`image ${file} is ${natural.w} px wide; close-ups look soft below ${VIEWPORT.width * 2} px`);
      const k = VIEWPORT.width / natural.w;
      const scaled = Object.fromEntries(Object.entries(boxes).map(([n, [x, y, w, h]]) => [n, { x: x * k, y: y * k, w: w * k, h: h * k }]));
      return s.shot(name, `return Object.assign({ image: bb(one('#img')) }, ${JSON.stringify(scaled)});`, { settleMs: 200 });
    },
    /** Any HTML you generate (a full document or a fragment); boxes as in shot(). Project files load as /project/<path>. */
    async html(name, html, body = 'return {};') {
      await showLocal(name, /<html[\s>]/i.test(html) ? html : page(`<div class="page">${html}</div>`));
      return s.shot(name, body, { settleMs: 200 });
    },
    /** Record the data snapshot id from API responses whose URL contains urlPart; extract(json) returns the id. */
    pinSnapshot(urlPart, extract) {
      pg.on('response', async (r) => {
        if (!r.url().includes(urlPart) || r.status() !== 200) return;
        try { const id = extract(await r.json()); if (id) snapshots.add(String(id)); } catch { /* not JSON */ }
      });
    },
    /** Write meta.json and close. Fails when the data changed during capture. */
    async close() {
      meta.snapshot = [...snapshots].join(',') || null;
      fs.writeFileSync(path.join(shotsDir, 'meta.json'), JSON.stringify(meta, null, 1));
      await browser.close();
      if (snapshots.size > 1) {
        console.error(`The data snapshot changed during capture (${meta.snapshot}). Capture again so every number comes from one snapshot.`);
        process.exitCode = 1;
      }
      console.log(`wrote ${path.join('capture', 'shots', 'meta.json')} (${Object.keys(meta.shots).length} shots, snapshot ${meta.snapshot || 'not pinned'})`);
    },
  };
  return s;
}
