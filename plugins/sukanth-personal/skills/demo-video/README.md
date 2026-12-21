# demo-video

A Copilot skill that turns a goal and its context (links, repositories, files, notes) into a narrated, executive-quality video in a fixed house style: designed slides, spotlighted captures of web apps, terminal transcripts, code and screenshots, an optional animated 3D flow, neural voice-over, captions and chapters. It asks for anything missing and gets consent before capturing real data or using a cloud voice.

## Install

Pick one:

- **Copy the folder.** Put it at `~/.copilot/skills/demo-video/` (Windows: `%USERPROFILE%\.copilot\skills\demo-video\`), so that `SKILL.md` sits directly inside `demo-video/`. In a running session, type `/skills reload`; new sessions find it automatically. `/skills list` confirms it.
- **Install the plugin.** If it's published in a plugin marketplace (a git repository with `.github/plugin/marketplace.json`), register it once with `copilot plugin marketplace add <owner>/<repo>` (a git URL or local path also works), then run `copilot plugin install demo-video@<marketplace name>`. In the GitHub Copilot app, use **Customize**.

`copilot skill add <url>` doesn't work for this skill: it copies only `SKILL.md`, and the skill needs its `engine/`, `templates/`, `references/` and `examples/`.

## Requirements

- Python 3.10 or later, with `python -m pip install pillow numpy`
- FFmpeg 6 or later on `PATH`
- Node.js 18 or later and npm; each video project installs Playwright's Chromium and three.js (the skill asks first)
- For the final narration, an Azure AI Speech resource you may use: set `SPEECH_ENDPOINT` (Microsoft Entra ID through `az login`), or `SPEECH_REGION` with `SPEECH_KEY`, in the environment. Without one, drafts use silent timing or the operating system's voice.

Every project runs `python engine/preflight.py .` to check the toolchain before building.

## Use

```text
/demo-video <goal, audience, links or files, and length>
```

To try it offline first, build the bundled feature-update example (about two minutes on a laptop):

```text
python <skill folder>/scripts/new_project.py my-first-video --example uploader
cd my-first-video
npm install
npx playwright install chromium
node capture/capture.mjs
python engine/build.py . --draft-voice
```

The video and its captions, chapters, script and QA report land in `out/`. `SKILL.md` is the full workflow.

## Update or remove

- Copy install: replace the folder, then `/skills reload`. Remove it by deleting the folder.
- Plugin install: `copilot plugin marketplace update`, then `copilot plugin update demo-video`; remove with `copilot plugin uninstall demo-video`.

## Notices

The bundled fonts (SIL Open Font License) and icons (ISC License) are listed in `THIRD_PARTY_NOTICES.md`.
