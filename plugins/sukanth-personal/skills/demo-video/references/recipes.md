# Story recipes and writing rules

Every video argues one idea for one audience, in the same house voice and look. The recipe sets the order of scenes; the content decides which scenes exist. Drop a scene the subject has no evidence for rather than filling it.

## Recipes

Pick the recipe that matches the goal and show its outline at Gate 1. Shares are of the runtime; "screens" means captured screens with spotlights (web, terminal, code, images).

| Recipe | Use when | Scenes, in order |
|---|---|---|
| Product walkthrough | introducing a product or dashboard to leaders | title · problem (`problem`) · solution (`solution`) · live walkthrough, 5–8 screen sections (50–55%) · how it decides (`checks` or `steps`) · architecture (3D) · trust or freshness (`freshness` or `cards`), closing on the tagline |
| Feature demo or update | one feature, release or improvement | title · the problem (`statement` or `metrics`) · what changed (`compare`) · demo, 2–4 screen sections (35–45%) · how it works (`steps`, a code shot or 3D) · results (`metrics`, `image`) · what changes for the viewer (`cards`, rows) · close (`statement`) |
| How-to or tutorial | teaching a task | title (agenda = the steps) · the outcome (`statement`) · before you start (`cards`, rows) · one screen section per step (55–65%) · check the result (screens) · recap (`steps`) · close |
| Change or PR explainer | explaining a change and its impact | title · why (`statement` or `metrics`) · before and after (`compare`) · the change (code or diff shots) · the new behavior (screens) · risk and rollout (`timeline`, `cards`) · close |
| Architecture explainer | how a system works | title · the job it does (`statement`) · the parts (`cards`) · the flow (3D) · deep dives (`steps`, code, screens) · guarantees and failure modes (`cards`, rows) · close |
| Status or results update | progress, outcomes, a review | title · the headline (`metrics`) · highlights (`cards` or screens) · the trend (`image` of a chart, or screens) · milestones (`timeline`) · risks and asks (`cards`, rows) · next steps · close |
| Proposal or pitch | asking for a decision | title · the problem (`problem` or `metrics`) · the proposal (`solution` or `statement`) · how it works (`steps` or 3D) · options (`compare`) · the plan (`timeline`) · the ask (`statement`) |
| Incident review | a blameless postmortem | title · impact (`metrics`) · what happened (`timeline`) · root cause (`steps`, code, 3D) · the fix (screens) · prevention (`cards`, rows, with status tones) · close |
| Custom | anything else | title, then the scenes the goal needs, closing on the one sentence to remember |

**Length.** Budget about 118 words per minute of runtime (about 145 while speaking) and about 10.5 words per beat: 2:00 is about 235 words and 22 beats; 3:00 about 350 and 33; 5:00 about 580 and 55. To shorten, cut whole scenes or sections first, then words; never raise the voice rate above +10%.

**Screen sections.** Each section has 3–10 beats: one orienting beat with a wide camera, one to four detail beats with a close camera and one number each, and one insight or action beat. Show a real click whenever the screen changes state. A product walkthrough runs its sections in this order, skipping what the product lacks:

1. orientation: navigation and data freshness
2. controls: search, filters, scope
3. the headline numbers
4. the chart that explains why
5. the prioritized list: what each column and tag means
6. drill-down to the evidence, with real clicks
7. the detail page, ending on traceability (version, timestamps)
8. secondary views: quality, history, failures, sources, settings

**3D flow.** Use it when movement between parts matters: a data pipeline, a request path, CI/CD, an event flow. Two to six stations left to right; five beats is typical: the wide view, then each station or group in flow order, ending on the payoff. The flow is linear: for a branching topology, show a diagram image with callouts instead (an image shot with spotlights).

## Narration

**Voice.** Azure AI Speech `en-US-AndrewMultilingualNeural` at `+7%`, narration only: no music or sound effects. Each beat is one clip.

**Beats.** One beat is one narration clip and one visual state: 3–20 words (median 10), at most two sentences. A sentence may run across beats: end the beat with a comma and start the next in lower case, so the picture changes mid-sentence.

**Register.** Calm, factual, confident; present tense, active voice. Say what it means, not what the screen says: the label names the thing, the voice says why it matters. Start with the subject on screen ("Search finds any purchase,").

**Never** use "we", "I", "let's", "as you can see", "click here", "simply", "seamless", "powerful" or "revolutionary", and never ask the viewer a question.

**Numbers** are exact and on screen while spoken: thousands separators (12,480), whole percentages (6%), and words for small counts and time spans ("seven purchases", "every six hours", "thirty days"). Units the voice should expand go in words ("eight-megabyte chunks"; the screen shows "8 MB").

**Devices.** Colon reveals, lists of three, and one idea per beat. A contrast pair (the tagline, such as "approved versus spent") may open and close the video. State guarantees with "never" ("it never blocks a purchase").

**Pronunciation.** Product and resource names that the voice misreads get an alias, phoneme or spelling in `voice.pronunciations`; captions keep the written form.

### Patterns

Copy the shape, never the content.

| Moment | Pattern | Illustration |
|---|---|---|
| Open | "{Name}: {what it is}, {where or for whom}." | "SpendLens: spend drift detection, built into Contoso Finance." |
| Today | how it works now, and why that's useful | "A budget pre-approves routine purchases, so matching purchases are approved automatically." |
| Scale | a period and two numbers | "In thirty days, 12,480 purchases ran under 860 budgets." |
| Gap | "But …", then "Nothing …" | "But every check stops at the request. Nothing compares what was spent with what was approved." |
| Consequence | a colon and three items | "Budgets drift: scope grows, vendor lists go stale, and no one sees the gap." |
| Solution | "{Name} closes that gap: it …" | "SpendLens closes that gap: it compares what each budget approved with what was spent." |
| Before and after | "Before, …" then "Now, …" | "Before, a drop discarded all progress. Now, a retry sends only what's missing." |
| Outcomes | "Each {item} gets one of {n} outcomes: …" | "Each purchase gets one of three outcomes: within budget, potential drift, or insufficient signal." |
| Guarantee | "And it's read-only: it never …" | "And it's read-only: it never blocks a purchase or freezes a budget." |
| First screen | "Here's the live {screen} in {environment}." | "Here's the live dashboard in the pilot environment." |
| Element | subject, verb, benefit | "filters scope every number, and owners see only their cost centers." |
| Headline | the number, then its meaning | "6%, 748 purchases, show potential drift," |
| Why | "The {chart} explains why.", then the lever | "Only 3,120 come from budgets that list their vendors: the biggest lever." |
| Evidence | terse pairs | "Approved: one vendor, Fabrikam." then "Observed: Northwind. Outside the budget." |
| Action | the consequence, then what to do | "so the budget is marked recurring: fix the budget first." |
| Step (how-to) | the action and its result | "Run the upload once; it prints the job ID to watch." |
| Code | what the change does, not the syntax | "An upload now starts from the server's committed offset," |
| Result | the number, the baseline, the period | "In the pilot, 97% of large uploads completed, up from 71%." |
| Timeline | the date and what happened | "Preview opened November 10, and three teams piloted it from November 24." |
| Architecture | "Under the hood, …", then one line per station | "It writes a snapshot, and publishes by moving a single pointer." |
| Trust | a "never" statement | "Stale data never reads as drift, and a failed run keeps the last good results." |
| Ask | the decision and its cost | "Approving the pilot needs two engineers for six weeks." |
| Close | "That's {Name}: {the one sentence}." | "That's SpendLens: what each budget approved, versus what was actually spent." |

## On-screen text

- **Kickers:** short and uppercase by design, such as "01 · The problem", "02 · What changed", "Pilot results".
- **Slide titles:** one idea, at most nine words. A two-line contrast title puts the second line in muted text.
- **Screen labels:** at most eight words, sentence case, "·" between parts, at most one number. Name what is highlighted; don't repeat the narration. Examples: "Look up any purchase or budget", "748 of 1,610 compared, about 46%".
- **Chips:** at most five words. A status word keeps its status color everywhere.
- **Color carries meaning:** blue is intent or information, orange is what really happened or needs attention, green is good, gray is unknown, red is a consequence or failure.
- **Separators:** a middle dot "·" between items in labels, footers and kickers; no slashes or pipes.
