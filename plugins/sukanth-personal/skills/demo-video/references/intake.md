# Intake and gates

The skill never assumes intent, and it keeps questions few by doing the reading first. It infers what the sources settle, asks for the rest in batches, and waits for an explicit answer at each gate, even when otherwise running autonomously.

## Before asking

Read the request and everything it points to: the product or URL, repositories, pull requests, docs, dashboards, files and notes. From them, draft:

- the goal: the decision, update, lesson or demo the video serves, and the one sentence the viewer should remember
- the audience and the recipe (`references/recipes.md`)
- an outline: one line per scene, saying what it shows and what it proves
- the visuals each scene needs, and where each comes from
- facts already verified (with sources) and the gaps

## How to ask

- Use the ask_user tool, never a question in plain text. Batch related questions: usually one or two forms of up to six fields. Ask more when needed; never skip a required question to save a round trip.
- Ask only what the request and sources leave open. Never re-ask something answered; record every answer, decision and consent in `HANDOFF.md`.
- Offer the house default as the default value, labelled "(house default)". A default counts only when the user accepts it.
- If the user doesn't know, propose how to find out (read the code, ask an owner, check a dashboard) and confirm that plan.
- If the user declines a required item, stop and say exactly what is blocked.

## Gate 1: plan and consents

Before creating the project, installing anything, capturing, or calling any service. Show the restated request (three to five bullets) and the proposed outline, then ask whichever of these are still open:

| Topic | Fields (type: options) |
|---|---|
| Story | goal and the one sentence to remember (text) · audience (choice: executives, engineering leadership, engineers, customers, partners, new hires, other) · recipe (choice: the recipes, custom) · outline (approve, or edit as text) · maximum length (choice: 2:00, 3:00, 5:00 (house default), other) |
| Visuals | sources (multi-select: live web app, local app or static page, terminal transcripts I'll approve, code or diffs, images I provide such as screenshots, diagrams or charts, slides and 3D only) · URLs, files or commands to show (text) · environment and maturity for the title (text, or "none") · 3D flow (choice: yes with stations from the code or docs, confirmed with me; I'll describe it; no) |
| Live capture (only when real data may appear) | account to sign in with; the user signs in themselves (text) · may real data appear on screen (yes/no) · what to mask, such as names, emails or customers (text) · data snapshot to pin (text, or "latest at capture") |
| Voice | narration (choice: Azure AI Speech house voice, en-US-AndrewMultilingualNeural at +7% (house default); OS draft voice until later; silent draft until later) · service and consent: the narration text, and the synthesized audio for checking, are sent to the chosen Azure resource (choice: Entra ID sign-in to an endpoint; key in an environment variable; not yet) · names and acronyms, and how to say them (text) |
| Output | project folder (text) · delivery (multi-select: keep the files locally (house default), attach them in chat, upload to SharePoint or OneDrive, other) |

## Gate 2: draft review

Before synthesizing narration. Show:

- the script: `python engine/validate.py . --table`, with the estimated length
- the contact sheets from `python engine/build.py . --placeholder --stills beats` (or `--draft-voice`)
- every captured screen, for the privacy check

Ask: approve, or request changes; and confirm nothing sensitive is visible. Repeat until approved. Approval authorizes synthesis with the service consented at Gate 1.

## Gate 3: final review

After the full build. Show three to six key frames, the runtime and `out/qa-report.md`, and point to the contact sheets in `out/qa/`. Ask: approve, or request changes. Make changes with the revision rules in `SKILL.md`, then show the changed frames again.

## Gate 4: share

Only when files will leave the machine. Confirm where and with whom before uploading, posting or sending anything.

## Always ask when

- The request conflicts with the house style: music, another voice, more than six minutes, custom branding colors, or a style change.
- A claim or number has no source, or two sources disagree.
- More than one product, environment, URL, repository or account fits the request.
- A screen shows people's data, customer names, secrets or anything that looks confidential.
- Resource names, internal hostnames or architecture details may be confidential.
- The request refers to an earlier video or file without saying which one.
- A required tool, permission or service is missing; ask before installing anything or using a paid service.

## Reconfirm when

The work goes beyond what was consented: a new account or environment, new screens with real data, a different speech service, or new recipients.
