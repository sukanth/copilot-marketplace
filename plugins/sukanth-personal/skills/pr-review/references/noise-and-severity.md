# Noise control, proof, severity and consensus

The goal is a review the author keeps reading: few comments, each one correct, provable and worth fixing.
Silence is a valid and common outcome. A false positive costs more than a missed nit.

## Posting bar: every item must hold

1. **Introduced by this PR.** The defect exists at the PR head (or merge result) and not at the merge base,
   or the PR makes a pre-existing defect newly reachable or materially worse. Prove it with a base-vs-head
   trace.
2. **Reachable.** A real caller, input, configuration or deployment path reaches it. Name it. "Could break
   something somewhere" is not a finding.
3. **Consequential.** Wrong behavior, a broken caller or contract, data loss or corruption, security or privacy
   exposure, an outage or reliability regression, a violated documented rule (quoted), a missing test that
   would let a realistic regression ship, or documentation that now states the opposite of the behavior.
4. **Not intentional.** It is not the stated purpose of the PR or its work item. An intentional behavior change
   is a finding only if it breaks a contract the PR does not acknowledge.
5. **Not already raised.** No open or resolved thread already covers it. If a resolved thread's fix is
   incomplete, follow up in that thread instead of opening a new one. Agreeing with an existing thread is not
   extending it; add to it only with new impact, another affected call site, or a missing piece of the fix.
6. **Fixable.** A concrete fix exists (code, config or text), ideally verified by a probe or test that fails at
   the head and passes with the fix.
7. **Agreed.** It survives cross-examination (see Consensus) with high confidence.

The four questions behind all seven: **Evidence** (gathered in this review, not from memory), **Impact** (lands
at a named site or consumer), **Real** (true now, not "could"), **Discriminating** (the obvious innocent
explanation was checked and ruled out).

## Never post

- Style, formatting, naming preferences, import order, or anything a linter, formatter or type checker catches.
- Pre-existing issues on unchanged code that this PR does not make worse.
- Speculation: "might", "could potentially", "consider", performance guesses without a hot path, hypothetical
  future requirements.
- Requests to add comments, docstrings, logging, type hints, or more specific exception types; removing unused
  imports or variables.
- "Add more tests" without naming the behavior that is unprotected and providing the test.
- Design preferences where the PR follows an established repository pattern.
- Issues silenced deliberately in code with a justification (for example a lint suppression with a reason).
- Environment-caused failures (local tool versions, OS path aliases, missing credentials), generated-file churn,
  and date-stamped freshness checks that also fail on the target branch.
- Praise, summaries, walkthroughs, "LGTM", or any analysis narrative as a PR comment.
- Anything that names models, a panel, consensus, rounds, or confidence scores.

## Proof table (coordinator fills one per candidate; drop a candidate the moment a row cannot be filled)

| Row | Content |
|---|---|
| Anchor | Head SHA, file and changed line(s) |
| Premise | What the change assumes or claims |
| Counter-evidence searched | Where you looked for proof that it is fine (callers, tests, docs, upstream handling, framework behavior) and what you found |
| Before → after | Behavior at the merge base vs at the head for one concrete input |
| Reachability | The real entry point or path that hits it |
| Consequence | What breaks, for whom |
| Introduced? | Base-vs-head evidence that this PR causes it |
| Remedy | Smallest complete fix, and the regression test |
| Verification | Probe or test result: fails at head, passes with the fix (or why execution is not possible). For model-driven behavior, see below |
| Confidence | high = traced end to end; medium = one link inferred (not postable) |

### Proving model-driven behavior (prompts, rubrics, agent instructions)

A test that pins wording proves the wording, not what a model does with it. To prove a behavioral claim about a
prompt or rubric: render the exact system and user messages the product sends (from the code, at base and at
head); build the smallest fixture that isolates the claimed case; run at least three trials each at base, at
head, and with the proposed fix, on the production model when it is available (otherwise the closest available
model, recorded as a limit). Treat the claim as proven only when at least two of three head trials show the
misbehavior and the base or fixed trials do not. Otherwise the candidate is unproven.

## Severity

| Severity | Meaning | Examples |
|---|---|---|
| **blocking** (P0/P1) | Must be fixed before merge | breaks an existing caller, contract or deployment; data loss or corruption; security or privacy exposure; crash or outage path; violates a rule the repository itself designates as blocking or non-negotiable (for example constitution principles that its governance says block review); contradicts the PR's stated intent; high-risk behavior change with no test |
| **suggestion** (P2) | Should be fixed; real but bounded impact | defect on an edge path with a workaround; cohesion gap that will drift (duplicated logic or a hand-copied subset of a shared source); documented-standard deviation; missing companion change (ADR, docs that are now false, regenerated artifact, regression test for new behavior) |
| **info** (P3) | Low value | never posted by default; listed to the user only |

Severity is not confidence. Omit what you are unsure of instead of lowering its severity. When reviewers
disagree on severity, use the median of the KEEP votes; on a tie, the lower one.

Confidence (0–100): 91–100 traced end to end with reproduction; 76–90 traced, not executed; 51–75 plausible
but a link is inferred; ≤50 speculative. Only ≥ 80 can be posted, and only after consensus.

## Consensus rules

- **Round 1 (blind discovery).** Each slot reviews independently, without other reviewers' output, existing PR
  threads, or earlier reviews. Overlap between slots is a signal, not the decision.
- **Quorum.** At least two thirds of the slots (2 of 3, 4 of 5) must return complete reports, from at least two
  vendors; the same applies to every voting round. Without quorum, no panel-derived finding is posted and the PR
  is not approved; the candidates go to the user.
- **Normalize.** The coordinator merges duplicates (same location and same mechanism) into candidates C1…Cn and
  records which slots raised each. It drops duplicates of existing threads (unless the fix is incomplete),
  provably pre-existing issues, and items on the never-post list, but sends any candidate two or more slots
  raised to Round 2 as "proposed DROP" so the panel can contest the drop.
- **Verify.** The coordinator fills the proof table, reproduces with probes where possible, and drafts and
  verifies the fix.
- **Skip.** With no candidates left (and no earlier threads to confirm on a re-review), there is no Round 2.
- **Round 2 (cross-examination).** Every slot votes KEEP or DROP on every candidate after seeing the
  coordinator's verified facts. Cards never say who or how many raised a candidate.
- **Decision.**
  - POST when, among the votes cast by a quorum, at least two thirds are KEEP, at least one KEEP comes from a
    slot that did not raise the candidate (waived when every slot raised it independently in Round 1), the proof
    table is complete with high confidence, and no DROP vote contains counter-evidence the coordinator verified
    as true.
  - DROP when a DROP vote's counter-evidence is verified, or when KEEP votes are at most half.
  - Otherwise CONTESTED: run Round 3 on that candidate only, giving everyone the verified facts and the
    strongest argument on each side. Post only if Round 3 reaches the same bar.
  - A new candidate raised in Round 2 is proven like any other and then decided in its own Round 3.
- A single-slot finding can be posted only if it survives proof and then wins the vote.
- Model agreement alone does not establish correctness. A speculative finding is never posted, however many
  slots raised it; a well-proven finding is not dropped just because only one slot saw it first.
- The coordinator may veto any POST that fails the posting bar. The coordinator never overrides a DROP into a
  POST without a new round.

## Volume and consolidation

- One comment per distinct root cause. Fold sibling instances of the same mistake into one comment that lists
  each location; anchor it on the most representative changed line.
- Default cap: 6 inline comments per PR per review. If more survive, post the highest-severity ones and list
  the rest to the user, not on the PR.
- Never post a summary comment. GitHub requires a review body for COMMENT and REQUEST_CHANGES reviews; `pr.py`
  uses one neutral line.

## Vote (default policy; the user can override per run)

| Outcome | Azure DevOps | GitHub |
|---|---|---|
| The review found nothing (SKILL.md step 8.3) | Approve (10) | APPROVE |
| At least one blocking comment posted | Waiting for author (−5) | REQUEST_CHANGES |
| Only suggestions posted, or a verified problem is still open in an existing thread | Leave the vote unchanged | COMMENT with the comments, or nothing |
| Review incomplete (no quorum, the PR kept moving, a CI failure you could not classify) | Leave the vote unchanged | Nothing |
| PR authored by the current user, or a draft | No vote; findings go to the user | No vote |

Only findings withhold approval. A description that calls the change unfinished, merge conflicts, pending
checks, missing reviewers and auto-complete are reported to the user, not reasons to hold the vote. `pr.py`
enforces the mechanical parts: it refuses to vote on a draft or your own PR, to approve while posting comments,
or to approve when the target branch changed files this PR touches since the review, unless `--force-vote` is
passed on an explicit user request. Re-approving a new iteration sends `isReapprove`, so Azure DevOps counts it
as sign-off on the latest iteration; change an earlier approval to waiting for author when a new blocking issue
is posted.

## Provenance

These rules combine the requester's own review history (blind panels at maximum reasoning, coordinator
reproduction, two-round consensus, inline comments with verified fixes, approve when clean) with published and
internal practice: Anthropic's code-review plugin (parallel reviewers, a validation pass per finding, a
confidence threshold of 80, its do-not-flag list), OpenAI Codex's review rubric (P0–P3, the eight-part
"is this a bug" gate, short comments, tight suggestion ranges), Google's engineering practices and Microsoft's
engineering playbook (what to look for, comment tone), Conventional Comments, the `cross-model-review` skill
(blind fan-out, proof table, silence by default), and Microsoft Agency review skills (target-branch rules,
E-I-R-D evidence gate, existing-thread dedupe, ADO suggestion offsets, hook-free worktrees).
