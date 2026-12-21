# Engine design spec

The fixed visual, motion, audio and encoding spec the engine implements. Projects never restate it: they supply content in `storyboard.json`, and the engine renders every video the same way. Change the engine (and this file) only to evolve the house style for every video, with the user's approval. Writing and story rules live in `references/recipes.md`.

## Principles

- **Portable.** Project-relative paths only; Node.js and Python scripts, never shell-specific commands; fonts and icons bundled in `engine/`; the Chromium that Playwright installs. The same storyboard builds the same video on Windows, macOS and Linux.
- **Deterministic.** Every frame is a function of the storyboard, the captures and the narration timeline. Caches (slides, 3D frames, speech) are keyed by their inputs; the 3D frames carry a stamp of the timing they were rendered from, and the render refuses stale ones.
- **No external calls** except Azure AI Speech for the house narration, with the user's consent.

## Slides

**Canvas.** 1920×1080 CSS px rendered at 2× (3840×2160) after `document.fonts.ready` and image loads. Padding 92 px top, 120 px left and right, 80 px bottom. Fonts: Inter (variable) for text, JetBrains Mono for code and resource names, both SIL OFL, loaded from `engine/fonts/`.

**Background.** Two radial glows over a dark diagonal gradient, plus a 64 px grid of 1 px lines at `rgba(255,255,255,.025)` masked toward the upper right:

```css
radial-gradient(1100px 650px at 88% -12%, #163b6b 0%, rgba(22,59,107,0) 62%),
radial-gradient(900px 620px at -8% 112%, #0f3157 0%, rgba(15,49,87,0) 60%),
linear-gradient(158deg, #07111f 0%, #0a192d 55%, #06101c 100%)
```

**Palette.** text `#f3f7fc` · muted `#a3b4c9` · dim `#70839b` · blue `#59b0ff` (deep `#1f7fd6`) · green `#62d27c` · orange `#ffa44f` · gray `#b2bfce` · red `#ff7b7b` · yellow `#ffd36b` · panel `rgba(255,255,255,.055)` (strong `.085`) · line `rgba(255,255,255,.13)`. Blue is intent or information, orange what really happened or needs attention, green good, gray unknown, red a consequence.

**Type.** Kicker 21 px/650 uppercase, letter-spacing .24em, blue · slide title 60 px/720, line-height 1.08 (a muted second line at 600) · card title 30–33 px/680–720 · body 22–24 px muted, line-height 1.35 · big number 70 px (problem stats) or 92 px (metrics)/760 · statement 68 px/740 · chip 24 px/600 · caption and footer 18–20 px dim.

**Components.** Card: panel fill, 1 px line border, 22 px radius, 26–34 px padding; a tone tints the border (and the icon or value). Chip: pill, 9×20 px padding, status tones tinting fill 8–10% and border 40–50%. Banner: full width, 18 px radius, 22×30 px padding, 29–32 px text, a gradient tint from 16% to 4% of its tone, 40% border and a leading icon; generic banners sit 96 px above the bottom. Icons: Lucide line icons, 2 px stroke. Brand lockup on every slide but the title: a 42 px logo tile (`linear-gradient(140deg, #3aa0ff, #0f6cbd)`, glow) and the name at 21 px/600, top right.

**Layouts.** The title slide sets a 128 px logo tile and 128 px/780 name at (150, 220), the category at 46 px, the tagline at 38 px (intent blue, reality orange), the agenda pills on step 2, and the footer 52 px from the bottom. Generic layouts (statement, cards, metrics, steps, timeline, compare, image) center their content in the area between the title (from y 290) and the banner or bottom margin, so a single row never floats at the top; hidden parts keep their space, so nothing shifts between steps. The classic layouts keep their fixed coordinates: problem (flow at y 330, stats panel at x 1320, gap at y 600, symptoms at y 780, red banner at y 896), solution (intent vs reality at y 300, outcomes at y 500, capabilities at y 740, green guarantee at y 860), checks (inputs at y 290, normalization at y 530, guardrails and roll-up panels at y 625), freshness (timeline at y 300, cadence chips at y 600, four guard cards at y 700). `render_slides.mjs` reports text outside the safe area (24 px) and content that runs into a banner.

## Screens

**Capture.** Playwright Chromium, viewport 1600×900, device scale factor 2, light color scheme, `en-US`, the presenter's time zone. Full-page shots with animations off and the caret hidden, after network idle plus 1.5 s, scrolled to the top with focus removed. Local sources (terminal, code, image, HTML) render on a private origin in a light window centered on a `#eef2f7` page and sized to its content (900–1488 px wide), Inter and JetBrains Mono at 21 px; terminal lines color `✓`/`✗`/`!`/`↻` prefixes, code gets per-line syntax colors and diff backgrounds. Images are fitted to the 1600 px width, so every shot shares one coordinate system.

**Camera.** A virtual camera `(x, y, width)` on the full-page shot, height = width × 9/16. Widths 1100 (one value), 1240–1280 (a panel), 1600 (full width). Moves take 0.9 s, cubic ease-in-out.

**Spotlight.** Everything outside the highlight boxes dims toward navy `rgb(9,20,36)` at 58%. Each box gets 7 px padding and a 12 px radius, a 3 px accent ring `rgb(40,153,245)` inside a 2 px white ring at 92%. It fades in over 0.35 s; the same number of boxes on the same shot morph with the camera instead.

**Label chip.** A 50 px pill filled `rgb(11,24,44)` at 95%, 2 px accent border, 12 px accent dot, 27 px semibold white text, 14 px above the boxes (else below, else inside the top edge), rising 10 px as it fades in.

**Clicks.** A pre-pan (0–0.7 s) if needed, a white arrow cursor travelling 0.7 s, a ripple growing 8→42 px over 0.45 s, a 0.5 s crossfade or accordion reveal, then the camera move and the new spotlight. A shot change without a click crossfades over 0.5 s.

**Overlays.** The chapter chip at (28, 1004): a 40 px pill at 84%, 19 px semibold uppercase `rgb(214,231,250)` "{GROUP} · {SECTION}", fading out when a spotlight overlaps it. A 6 px progress bar along the bottom edge for the whole video, with a notch at each chapter.

## 3D flow

**Engine.** Three.js r170 in a 1920×1080 page exposing a deterministic `window.renderAt(t)`, rendered headless at 30 fps from the beat cues. ACES filmic tone mapping, a 36° perspective camera, a half-float target with 4× MSAA, UnrealBloom (0.85, 0.55, 0.92). Background and fog `#091424`; hemisphere, white key and blue rim lights; a `#0b1829` ground with a 2-unit grid.

**Stations.** Laid out left to right with 4.4-unit gaps (1.9 next to a gateway) and centered. Each sits on a rounded dark pedestal with glowing edges, standard material (metalness .35, roughness .38, emissive about .3 in its color). Shapes: `db` stacked three-layer cylinders (the first item larger), `job` a rounded box with one slab per phase, `store` a translucent cylinder of snapshot discs with a pointer, `api` and `box` rounded boxes, `gateway` an angled arch with a glass pane, `screens` tilted screens with miniature pages, `queue` five upright slabs, `model` a faceted gem, `user` a figure, `docs` stacked sheets. Several items in one station stack along depth (scaled to 72% for large shapes). Colors (3D, label): blue `#2f8fff`/`#62b3ff`, cyan `#2ec5e6`/`#5fd6ef`, violet `#a07bf2`/`#bba1f4`, green `#41cc66`/`#66d785`, orange `#ff8a3d`/`#ffa553`, teal `#27cfc6`/`#4fdcd3`, yellow, red.

**Motion.** Catmull-Rom tubes join each station to the next (fanning in or out between multi-item stations), each carrying four to six glowing packets with three shrinking trails, crossing in about 2–3 s. Control signals are dashed arcs with one slower packet and a note. The focused stations glow and the rest dim to about 32%; a `job` lights its phases one by one during its first focus beat; a `store` drops a new disc and moves its pointer; `screens` brighten; a `model` turns.

**Camera.** The wide view frames every station (distance about 0.92 × the span) with a slight dolly-in during the first beat; a focus frames its stations from the front right and above (distance 16 + 0.8 × their extent). Transitions take 1.7 s, eased, with a gentle sway of 0.07·sin(0.33t) + 0.05·sin(0.13t) radians.

**Labels and HUD.** HTML projected every frame: compact chips in the wide view, full cards (kicker, title, mono resource, one or two lines) on focused stations, other labels hidden in close-ups. Top left: the title at 44 px/800 and a subtitle; top right: one numbered pill per labeled station, glowing in its color when focused; bottom left: "● Data in motion" and the signals legend.

**Rendering.** Chromium uses the GPU through ANGLE when it gives a real WebGL2 context (Metal, Direct3D 11 or Vulkan) and SwiftShader otherwise; each worker is its own browser (up to eight), which is what makes rendering parallel.

## Timing

- **The timeline comes from the audio.** A beat's visual change starts at its start; its narration starts after a lead: 1.0 s for the first beat of the video, 0.95 s for the first beat of a scene (a 0.6 s crossfade plus 0.35 s), 0.4 s for a screen beat, 0.35 s for a slide step, and for a click the pre-pan, cursor, click, transition and 0.35 s.
- **Tails.** 0.25 s after each clip, 0.45 s at the end of a scene.
- **Open and close.** A 1.0 s fade from black; a 2.0 s final hold whose last 1.4 s fades to black.
- **Transitions.** Scenes crossfade over 0.6 s and slide steps over 0.45 s; each slide scene pushes in from 1.0 to 1.022 around a point 45% from the top. Every movement and fade uses cubic ease-in-out.

## Audio, captions and encoding

- **Narration.** Azure AI Speech, `riff-48khz-16bit-mono-pcm`, one clip per beat cached by a hash of voice, rate and SSML; silence trimmed at −48 dBFS in 10 ms windows, keeping 30 ms before and 80 ms after. Each clip is transcribed and compared with the spoken form; a word error rate above 12% is flagged. Drafts use silent clips timed at 145 words per minute, or the operating system's voice; both are marked as drafts and QA treats them so.
- **Mix.** Clips placed at their start times, peak-normalized to −1 dBFS, then `loudnorm` to −16 LUFS, true peak −1.5 dB, LRA 11; AAC 192 kb/s, 48 kHz stereo.
- **Captions.** SRT and VTT from the written script, also embedded as `mov_text`; split at sentence punctuation and commas to at most 84 characters per cue and two lines of about 46; each cue timed by its share of characters in its clip.
- **Chapters.** One per scene, embedded and in `chapters.txt`.
- **Master.** The workers compose frames and convert them to BT.709 limited-range 4:2:0 themselves (integer math, matching FFmpeg's conversion), so each encoder only encodes: H.264 High, CRF 18, preset medium, 30 fps, GOP 60, `aq-mode=3`, `+faststart`, in 300-frame segments in parallel, then concatenated without re-encoding.
- **Share copy.** At most 64 MiB: two-pass H.264 (preset medium) at about 0.9 × (64 × 8,389 ÷ seconds) − 128 kb/s, AAC 128 kb/s, the same captions and chapters.

## Quality gates

`engine/qa.py` checks, and the review confirms:

- The duration is within the target, the frame count is 30 × duration, and audio and video are the same length.
- Every narration onset is within 0.1 s of its scheduled time (final narration only).
- Integrated loudness is −16 ± 1 LUFS (final narration only).
- Captions use the written form, at most two lines per cue; chapters match the scenes.
- The share copy is at most 64 MiB with SSIM at least 0.99 against the master on screens and 3D.
- In every contact sheet: the spotlight on what the narration names, a readable label clear of the chip and progress bar, no clipped text, spinner, error or personal data, and every spoken number on screen.
