---
name: demo-video
description: "Create a narrated, executive-quality video about anything, from real evidence, in one fixed house style: a product walkthrough, feature demo or update, how-to, change or release explainer, architecture overview, status or results update, proposal, or incident review. Combines designed slides, spotlighted captures of live web apps, terminal transcripts, code and diffs, and screenshots or diagrams, an optional animated 3D flow, neural voice-over, captions and chapters. Invoke as /demo-video followed by what the video should achieve and its context (links, repositories, files, notes). Asks for whatever is missing or ambiguous and gets consent before capturing real data or using a cloud voice; never assumes intent. Builds the same on Windows, macOS and Linux. Not for editing existing footage, webcam or live screen recordings, music, or portrait shorts."
argument-hint: "<goal, audience and context: links, repos, files, notes, length>"
---

# /demo-video

`/demo-video <goal and context>` turns what the user wants to communicate, and the evidence behind it, into a narrated 1920×1080 video in the house style: quiet dark slides frame the argument, real screens prove it with camera moves and spotlights, an optional 3D flow shows the machinery, and a calm neural voice carries it. The look, voice and pacing are fixed in the engine; the user's goal picks the story, and their sources supply every fact.

`<skill>` means the folder that contains this file.

## What it can show

| Visual | Source | Use for |
|---|---|---|
| Slides (12 layouts) | text in the storyboard | title, statements, metrics, steps, timelines, before/after, cards, charts or diagrams as images |
| Screens with spotlight, labels and clicks | a live or local web app; a terminal transcript; a code file or diff; an image (screenshot of any app, diagram, chart) | proof: the real product, command, change or result |
| 3D flow | 2–6 stations, left to right | how data or requests move through a system |

Story recipes (`references/recipes.md`): product walkthrough, feature demo or update, how-to, change or PR explainer, architecture explainer, status or results update, proposal, incident review, or a custom mix.

## Rules

1. **Never assume intent.** Infer what the sources settle; ask the user everything else with the ask_user tool, batched (`references/intake.md`). A house default applies only once the user accepts it. If a required answer is missing, stop and say what is blocked.
2. **Truth.** Every number, name and claim comes from the user's sources: the live product, code, docs or data. Record each in `facts.md` (claim → source). Never invent, round up or "illustrate" a number. Capture every screen from one data snapshot, and keep each spoken number on screen while it's spoken.
3. **Read-only and private.** Never change product data or settings. The capture never runs commands: terminal shots render transcripts the user has approved. The user signs in themselves; never type, store, log or show secrets. Mask people's names and emails.
4. **Consent first.** Before capturing real data, sending narration to a cloud speech service, or sharing files outside the machine, get explicit consent for exactly that.
5. **Honest status.** Name the environment and maturity on the title; never imply production readiness, sign-off or results that don't exist.
6. **Fixed style.** Don't restyle, re-voice or re-time a project. Music, another voice, custom branding or more than six minutes need the user's explicit approval.

## Workflow

| Step | Work | Gate |
|---|---|---|
| 1. Understand | Read the request and every pointer; draft the goal, audience, recipe, outline and visuals; list the unknowns | none yet |
| 2. Plan | Restate the request and show the outline; ask the unknowns and the consents | **Gate 1: plan and consents** |
| 3. Project | Create the project, install, preflight (ask before installing anything) | |
| 4. Write | `brief.md`, `facts.md`, `storyboard.json`, `capture/capture.mjs`; validate | |
| 5. Capture | The user signs in once if needed; capture; validate the boxes | |
| 6. Draft | Silent or OS-voice draft: a still of every beat | **Gate 2: script, stills, privacy** |
| 7. Final | House voice, full build, QA, review every contact sheet | **Gate 3: final cut** |
| 8. Deliver | Files from `out/`; share only as agreed | **Gate 4: before anything leaves the machine** |

**1–2.** Look at the product, code, docs and data the request points to before asking anything, so questions are few and specific. Choose a recipe and draft the outline: one line per scene, what it shows and what it proves. Gate 1 approves the plan, the visuals, any live-capture scope (account, real data, masking), the voice service and the project folder.

**3.** `python` is `py` on Windows if needed. Every command runs in the project folder with relative paths.

```text
python <skill>/scripts/new_project.py <folder> --name "<Name>"
cd <folder>
npm install
npx playwright install chromium
python engine/preflight.py .
```

**4.** Write the brief and facts first, then the storyboard from the recipe (`references/recipes.md`) in the format of `references/storyboard-schema.md`; the two examples are complete models. Write `capture/capture.mjs` with one shot per screen state, each returning a box for everything the storyboard frames, highlights or clicks. Then `python engine/validate.py . --table` and fix every error.

**5.** For a signed-in site: `npx playwright codegen --save-storage=capture/auth.json <url>` (the user signs in; the file holds cookies and never leaves the project). Pin the data snapshot with `s.pinSnapshot`. Then `node capture/capture.mjs` and validate again.

**6.** `python engine/build.py . --placeholder --stills beats` writes a still of every beat and contact sheets to `out/stills/` in seconds; `--draft-voice` instead uses the operating system's voice so pacing can be heard, and `--preview` makes a fast draft video. Nothing leaves the machine. At Gate 2, show the `--table` script, the contact sheets, and every captured screen for the privacy check.

**7.** Set `SPEECH_ENDPOINT` (Microsoft Entra ID through the Azure CLI) or `SPEECH_REGION` with `SPEECH_KEY` in the environment, never in files. Then:

```text
python engine/tts.py .            # listen to every clip it flags (word error rate above 12%); fix text or pronunciation
python engine/build.py .          # validate → voice → slides → cues → 3D → render → package → QA
```

Read `out/qa-report.md` and view every sheet in `out/qa/`: the spotlight sits on what the narration names, labels are readable, and there's no clipped text, spinner, error or personal data. Show the key frames and QA results at Gate 3.

**8.** Deliver from `out/`: the master and share MP4s (share copy at most 64 MiB), SRT, VTT, chapters, script, thumbnail and 3D still. Report the runtime, data snapshot, QA results, and anything assumed or unverified. Keep `HANDOFF.md` current throughout, so the work resumes cleanly after an interruption.

## Revisions

- Edit `storyboard.json` and rerun `python engine/build.py .`. Only changed narration is re-synthesized; slides and 3D frames re-render only when their inputs change.
- To shorten, cut whole scenes or sections first, then words. Never raise the voice rate above +10%.
- Archive a delivered cut (for example `out/v1/`) before revising if the user may want it back.
- To refresh an older project's engine: `python <skill>/scripts/new_project.py <folder> --update-engine`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Preflight: Chromium + WebGL2 fails | `npx playwright install chromium` in the project folder |
| "Narration for beat … is missing or out of date" | `python engine/tts.py .` (or the draft flag you're using) after any text change |
| "step N is past the … slide's last step" | Lower the beat's step, or add the part it should reveal |
| "box '…' is not in shot '…'" | Return that box from the shot in `capture/capture.mjs`, then capture again |
| "content outside the safe area" or "runs into the banner" | Shorten the text it quotes, or split the slide |
| "The 3D frames … don't match the current narration timing" | `python engine/build.py . --from cues` |
| HTTP 401 or 403 from the speech service | `az login` for Entra ID (custom-domain endpoint only), or set `SPEECH_KEY` |
| HTTP 429 from the speech service | The script retries; raise `SPEECH_MIN_INTERVAL` |
| The capture shows a sign-in page | Refresh `capture/auth.json` with the codegen command in step 5 |
| "The data snapshot changed during capture" | Capture again, so every number comes from one snapshot |
| 3D renders slowly | It uses the GPU when Chromium can (Metal, Direct3D, Vulkan) and SwiftShader otherwise; `DEMO_VIDEO_GPU=0` forces SwiftShader |

## Reference

| File | Read when |
|---|---|
| `references/intake.md` | Starting: what to infer, what to ask at each gate, when to always ask |
| `references/recipes.md` | Planning and writing: story recipes, narration and on-screen text rules |
| `references/storyboard-schema.md` | Writing the storyboard and capture script: every field, slide layout, screen source and 3D option |
| `examples/spendlens/` | A product walkthrough of a web app (a static mock), with the classic problem/solution/logic/freshness slides |
| `examples/uploader/` | A feature update without a live product: terminal transcript, diff, app screenshot, chart, custom 3D flow |
| `engine/DESIGN.md` | Only to change the engine: the fixed visual, motion, audio and encoding spec |

To build an example end to end without a speech service: `python <skill>/scripts/new_project.py <folder> --example uploader`, the setup commands from step 3, `node capture/capture.mjs`, then `python engine/build.py . --draft-voice`.
