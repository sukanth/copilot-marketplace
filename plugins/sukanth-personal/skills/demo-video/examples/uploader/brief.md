# Brief: Contoso Uploader 3.2 (fictional example)

Contoso Uploader, its numbers and its code are invented, to show a feature-update video built without a live product: terminal transcript, code diff, an app screenshot and a chart. Don't reuse any of it for a real product.

```text
GOAL
  What the video is for: announce resumable uploads to the teams that use the CLI and SDK
  Audience: engineering teams and their leads
  The one sentence to remember: large uploads now pick up where the network left off
  Recipe and maximum length: feature update · 3:00

SUBJECT
  Name: Contoso Uploader 3.2 · Category: Resumable uploads for large files
  Tagline: Pick up where the network left off. · Kind label: Feature update
  Environment: none (fictional example) · Date: December 2, 2026

STORY
  1. The problem: a drop restarted every upload from zero
  2. What changed: restart versus resume
  3. Demo: a 4 GB upload survives a drop (terminal), the desktop setting (screenshot)
  4. Under the hood: the code change (diff), four steps, the flow in 3D
  5. Rollout, results (metrics and weekly chart), what changes for teams, summary

EVIDENCE AND VISUALS
  Facts: facts.md (all invented)
  Screens: terminal transcript, assets/resume.diff, assets/settings.png, assets/completions.png

FLOW FOR THE 3D SCENE: client → chunk queue → upload API → blob storage; the client asks the API for the committed offset

DELIVERY: draft voice is enough for the example; no sharing
```
