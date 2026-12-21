# storyboard.json and capture format

`storyboard.json` is the single source of a video's content: the `video` block, the `voice`, and the `scenes` in order. The engine turns it into slides, screens, 3D frames, narration, captions and the final cut. Text fields accept `**bold**` (blue in statements and taglines), `*emphasis*` (orange), `` `code` `` and `\n` line breaks. Complete models: `examples/spendlens/storyboard.json` (product walkthrough) and `examples/uploader/storyboard.json` (feature update).

## video

| Field | Meaning |
|---|---|
| `name` | The subject: product, feature, release, system or topic (title slide, brand lockup, file names) |
| `category` | One line under the name, at most six words |
| `tagline` | A sentence, or a contrast pair `{ "text", "intent", "reality" }` whose two words render blue and orange and must appear in `text` |
| `kind` | The video's label, such as "Executive walkthrough" (default), "Feature update", "How-to", "Incident review"; used in the footer, chapter metadata and file names |
| `icon` | Icon for the logo tile (see Icons) |
| `environment`, `status` | Title footer: "{kind} · live data from the {environment} deployment · {status}" |
| `footer` | Replaces that footer text entirely (for videos without a live environment) |
| `date` | Date on the title slide |
| `agenda` | Up to four items on the title's second step (the thumbnail); default: the first four chapters |
| `uiLabel` | Group label for screen scenes without their own chapter; default "Live walkthrough" |
| `maxLength` | Target length, "5:00" by default; drives the word budget and the duration gate |
| `output` | Base file name; default `{name}-{kind}` |

The legacy key `product` is read the same way; if both exist, `video` wins.

## voice

| Field | Meaning |
|---|---|
| `name` | Azure AI Speech voice; the house voice is `en-US-AndrewMultilingualNeural` |
| `rate` | SSML prosody rate; the house rate is `+7%` (never above `+10%`) |
| `language` | Default `en-US` |
| `pronunciations` | `{ "text", "alias" }`, `{ "text", "ipa" }` or `{ "text", "spell": true }`; applied to speech only |

## scenes

Every scene has a unique `id`, a `kind` (`slide`, `ui` or `three`) and `beats`. Every beat has a unique `id` and its narration `text` (3 to 20 words, one idea).

Chapters: slide and 3D scenes have a `chapter` title. Screen (`ui`) scenes have a `section`, and their chapter reads "{chapter}: {section}", where `chapter` defaults to `video.uiLabel`; the same text, uppercase, is the on-screen chip. Set `"chapter": ""` to show the section alone.

### Slide scenes

`slide.type` picks a layout. Each beat's `step` is the cumulative build state it shows: a beat may skip steps, and a slide may open on a later step. `python engine/validate.py .` reports each slide's exact step count.

**Generic layouts** reveal their parts one per step, in order: the first part is step 1, the kicker and title are always visible, and a `banner` (with `bannerTone`, `bannerIcon`) is the last part. `"reveal": "together"` shows every part at step 1; a part's own `step` overrides (for parts that aren't objects: `textStep`, `supportStep`, `chipsStep`, `imageStep`, `bannerStep`).

| Type | Parts, in order | Fields |
|---|---|---|
| `statement` | text · support · chips · banner | `kicker`, `text` (the statement), `support`, `chips` [{icon, text, tone}] |
| `cards` | each card · banner | `kicker`, `title`, `cards` [2–6 × {icon, title, text, tone}], `columns` (1 = rows with icons), `numbered` |
| `metrics` | each metric · banner | `kicker`, `title`, `items` [1–4 × {value, label, tone, delta, deltaTone, note}], `caption` (period · source) |
| `steps` | each step (with its arrow) · banner | `kicker`, `title`, `items` [2–5 × {icon, title, text, tone, active}] |
| `timeline` | each milestone · banner | `kicker`, `title`, `items` [2–6 × {date, title, text, tone, now}]; the axis fills up to the `now` milestone |
| `compare` | left · right (with the middle icon) · banner | `kicker`, `title`, `left` and `right` {kicker, title, icon, tone, items[]}, `middleIcon` (default arrow), `middle` |
| `image` | the image and caption · banner | `kicker`, `title`, `src` (a project file such as a chart or diagram), `caption` |

**Specialized layouts** (the product walkthrough's classic slides) have fixed steps:

| Type | Steps | Fields |
|---|---|---|
| `title` | 1 name, category, tagline, footer · 2 agenda (the thumbnail) | `agenda` (optional) |
| `problem` | 1 flow · 2 stats · 3 gap · 4 symptoms · 5 banner | `kicker`, `title` [line, muted line], `flow` [3 × {icon, title, text}], `stats` [3 × {value, label}], `statsCaption`, `gap`, `symptomsLabel`, `symptoms` [3], `banner`, `bannerIcon` |
| `solution` | 1 intent vs reality · 2 outcomes · 3 capabilities · 4 guarantee | `kicker`, `title`, `intent` and `reality` {icon, title, text}, `compareIcon`, `outcomes` [2–4 × {tone, icon, title, text}], `capabilities` [3 × {icon, text}], `guarantee`, `guaranteeIcon` |
| `checks` | 1 title · 2 inputs and operator · 3 normalization · 4 guardrails · 5 roll-up | `kicker`, `title`, `left` and `right` {heading, value, example, source}, `operator` {symbol, text}, `normalize` {label, steps[], last}, `guardrails` {title, fallback, items[]}, `rollup` {title, rules [{tone, when, then}], note} |
| `freshness` | 1 title · 2 timeline · 3 roll-off bar · 4 facts · 5 guards | `kicker`, `title`, `timeline` {windowStart (%), before, window, ghost [left, right], now, ticks [{at (%), label}]}, `facts` [{icon, text}], `guards` [{when, condition, result, tone, icon}] |

Tones: `green` (good), `orange` (attention), `gray` (unknown), `blue` (information), and `red` for banners.

### Screen scenes (`ui`)

| Field | Meaning |
|---|---|
| `shot` | The captured shot shown in this beat (`capture/shots/{shot}.png`) |
| `cam` | Camera: a box to frame (`"name"`, or `{ "box": expr, "width": 1100–1600, "pad": 48 }`), or `[x, y, width]` in document CSS px; height is always width × 9/16. Omit it to frame the highlights. When the framed box is larger than the camera, the camera follows the highlights inside it |
| `hl` | One to three box expressions to spotlight |
| `label` | Label chip, at most 8 words, "·" between parts |
| `click` | Box in the previous beat's shot to click; the video animates the cursor, ripple and transition into this beat's shot |
| `pre` | Optional camera on the previous shot before the click |
| `reveal` | `["expand" or "collapse", box]` for an accordion transition that opens at the box's bottom edge |

A change of shot without `click` crossfades (a terminal printing more output, the next slide of a deck). A box expression is a box name from `capture/shots/meta.json`, a literal `[x, y, w, h]`, a union `["u", expr, expr, …]`, or padding `["pad", expr, px]`.

### Capture (`capture/capture.mjs`)

```js
import { openSession } from '../engine/capture_lib.mjs';
const s = await openSession({ project: PROJECT, storageState: 'capture/auth.json', mask: ['[data-testid="account-menu"]'] });
```

Every source writes `capture/shots/{name}.png` (1600 CSS px wide at 2×, light theme) and a set of named boxes in `meta.json`:

| Source | Call | Boxes |
|---|---|---|
| Web page, live or local | `await s.shot(name, boxesBody)` after navigating `s.page` (a Playwright page) | whatever `boxesBody` returns, using the helpers `bb(el, pad)`, `union(...)`, `one(sel)`, `all(sel)`, `heading(text)`, `section(heading)`, `button(name)`, `link(name)`, `testid(id)`, `textBox(text, sel)`, `tableBy(caption)`, `col(table, i, rows)` |
| Terminal transcript | `await s.terminal(name, [{ cmd, out }], { title, prompt, marks: { name: 'text' } })` | `term`, `cmd{i}`, `out{i}`, `entry{i}`, and each mark: the first line containing its text. Boxes hug the text. Never runs commands: paste output the user ran and approved |
| Code or diff | `await s.code(name, { file, text, from, to, title, language, diff, marks: { name: [first, last] or 'text' } })` | `code`, `line{n}` (file line numbers), and each mark. `.diff` and `.patch` files color added and removed lines |
| Image | `await s.image(name, 'assets/x.png', { boxes: { name: [x, y, w, h] } })` | `image`, and each box, given in the image's own pixels. Supply images at least 3200 px wide for crisp close-ups |
| Any HTML | `await s.html(name, html, boxesBody)` | as for web pages; project files load as `/project/{path}` |

Each post-click state is its own shot; the video animates the click between them. `s.pinSnapshot(urlPart, json => id)` records the data snapshot from API responses and fails the capture if it changes. `mask` blurs selectors in every web shot.

### 3D scenes (`three`)

```json
"architecture": { "title": "Architecture", "subtitle": "…", "legend": "…",
  "stations": [
    { "id": "api", "label": "API", "shape": "api", "chip": "Orders API", "kicker": "Service", "title": "Orders API", "resource": "/v2/orders", "lines": ["**read-only** · roles checked on the server"] },
    { "id": "db", "label": "Store", "shape": "store", "chip": "Orders DB", "kicker": "Database", "title": "Orders", "resource": "orders-prod", "pointerLabel": "current snapshot" } ],
  "signals": [ { "from": "db", "to": "api", "label": "Change feed", "wide": true } ] }
```

| Field | Meaning |
|---|---|
| `stations` | 2 to 6, left to right; data flows from each station to the next |
| `id`, `label` | Station id for focus and signals; `label` is its short HUD pill ("" hides the pill) |
| `shape` | `db` (stacked cylinders; the first item is primary), `job` (box with `phases` that light up in order), `store` (snapshot discs; a new one drops in and the `pointerLabel` pointer moves), `api`, `gateway` (arch), `screens` (`screens` [1–3 × {title, kpis[], variant}] with real headline numbers), `queue`, `box`, `model` (faceted gem), `user`, `docs` |
| `color` | `blue`, `cyan`, `violet`, `green`, `orange`, `teal`, `yellow` or `red`; each shape has a default |
| card | `chip` (compact label; names without spaces render in mono), `kicker`, `title`, `resource` (exact resource name), `lines` |
| `items` | Instead of the card fields: 1–4 cards for parallel instances (several sources, replicas); paths fan in and out automatically |
| `signals` | Up to three dashed control arcs between any two stations; `wide: true` also labels them in the wide view |

Each beat's `focus` is `"wide"`, a station id, or a list of ids to frame together. Start wide, then follow the flow. The legacy form (`sources`, `compute`, `store`, `serve`, `people` with focus names) still works.

## Icons

`scan`, `check`, `alert`, `help`, `info`, `clock`, `repeat`, `lock`, `db`, `grid`, `funnel`, `list`, `clip`, `pkg`, `compare`, `shield`, `cpu`, `server`, `monitor`, `users`, `user`, `wrench`, `eye`, `refresh`, `arrow`, `globe`, `gauge`, `x`, `search`, `chart`, `trend`, `file`, `book`, `cloud`, `dollar`, `bell`, `branch`, `pr`, `code`, `terminal`, `key`, `layers`, `link`, `play`, `rocket`, `zap`, `target`, `calendar`, `flag`, `settings`, `message`, `star`, `idea`, `dot`. Unknown names render as a dot, and validation reports them.

## Files the engine writes

| Path | Written by | Content |
|---|---|---|
| `capture/shots/*.png`, `meta.json` | `capture/capture.mjs` | Full-page 2× shots; size, data snapshot and boxes per shot |
| `audio/manifest.json`, `audio/cache/` | `tts.py` | One clip per beat, with duration, transcript and word error rate (or a draft flag) |
| `slides/png/{scene}_{step}.png` | `render_slides.mjs` | Every slide step at 3840×2160 |
| `three/{scene}.json`, `three/frames/{scene}/` | `render.py --cues`, `render_three.mjs` | 3D content and beat timings; one PNG per frame, stamped with the timing it was rendered from |
| `out/stills/` | `render.py --stills` | Review stills and contact sheets |
| `out/` | `render.py`, `package.py`, `qa.py` | Master and share MP4, SRT, VTT, chapters, script, thumbnail, 3D still, `qa-report.md`, `qa/beats-NN.png` |
