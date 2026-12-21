# Brief: SpendLens (fictional example)

SpendLens, Contoso Finance and every number here are invented, to show how a brief maps to a product-walkthrough storyboard with a live UI (a static mock). Don't reuse any of it for a real product.

```text
GOAL
  What the video is for: introduce SpendLens to finance and engineering leadership
  Audience: finance and engineering leadership
  The one sentence to remember: what each budget approved, versus what was actually spent
  Recipe and maximum length: product walkthrough · 4:00

SUBJECT
  Name: SpendLens ("Spend Lens") · Category: Spend drift detection in Contoso Finance
  Tagline: What a budget approved, versus what was actually spent (intent: approved · reality: spent)
  Kind label: Executive walkthrough · Environment: Contoso pilot (fictional example) · Date: December 2, 2026

STORY
  1. The problem: budgets approve spending fast; nothing verifies what was spent (12,480 purchases · 860 budgets · 41 cost centers)
  2. The solution: compare approved with observed; three outcomes; read-only guarantee
  3. Live walkthrough: Overview · Headline numbers · Coverage · Budgets, ranked · Drill-down
  4. What it checks: vendor set membership, normalization, guardrails, roll-up
  5. Architecture (3D), then data freshness and trust; close on the tagline

EVIDENCE AND VISUALS
  Facts: facts.md · Screens: mock/index.html (a static mock), two shots (ov, ovOpen) · Keep out of frame: the account menu (masked)

FLOW FOR THE 3D SCENE
  contosofin-prod.westus + invoice-ledger.eastus → spendlens-analysis (Claim, Read 30 days, Compare, Write, Publish; every 6 hours or on Refresh)
  → document database (immutable snapshots, one pointer) → SpendLens API /api/spendlens → Contoso gateway → SpendLens pages

PRONUNCIATION: SpendLens → "Spend Lens" · contosofin-prod → "Contoso fin prod"
```
