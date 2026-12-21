# Writing the inline comment

Write as a senior human reviewer who has done the homework: problem and impact first, then the evidence, then
the fix. No severity labels, model names, panel or consensus references, confidence numbers, or praise.

## Template

````markdown
**<One sentence: what goes wrong, for whom, under what condition.>**

<2–5 sentences: the mechanism. Cite code as `path:line` or `symbol` and quote the decisive fragment. Give one
concrete failing case (input, caller, configuration or environment). If a documented rule applies, name the
file and section. If you reproduced it, say so in one clause: "Reproduced at `<short-sha>`: …".>

**Suggested fix**
```<language>
<minimal, complete replacement code, config or text>
```
<Optional: the regression test that fails at this head and passes with the fix, as a second code block.>
````

Rules:

- One root cause per comment. List sibling locations in the same comment instead of opening more threads.
- Anchor on the changed line where the problem surfaces (the cause line, or the line that must change). For an
  intent or companion-change gap, anchor on the changed line that creates the gap.
- Keep it short: the headline plus at most two short paragraphs before the fix. No headers, no bullet lists of
  minor observations, no restating the diff.
- Be matter-of-fact. Comment on the code, not the author ("this call…", not "you…"). Don't overstate severity;
  state the conditions the problem needs.
- Never post a question or an ambiguous comment. If the author's intent is unclear and the answer decides
  whether something is a defect, raise it with the user instead of the PR.
- Never quote secrets, tokens, connection strings, or personal data; refer to them by file and line.
- In Azure DevOps, `#<number>` and `AB#<number>` render as work item links. Write "thread 268814134" or
  "work item 40374021" unless you mean to link one.
- The fix must be complete. If it needs edits in several places, say where each goes.

## Suggestion blocks (one-click apply)

Both Azure DevOps and GitHub render a fenced `suggestion` block as an applicable change that **replaces the
anchored line range** (`start_line`…`line`) exactly.

- Use a `suggestion` block only for a small, self-contained fix that lies entirely within the anchored lines
  and fixes the issue completely. Preserve exact indentation. No commentary inside the block.
- Keep the range short (about 10 lines or fewer). For larger or multi-location fixes, use a normal fenced code
  block with a language tag and say where it goes.
- Never combine a suggestion block with an anchor that doesn't cover every line it replaces.
- If the replacement itself contains a triple-backtick fence, open the block with four backticks
  (````` ````suggestion `````).
- Azure DevOps applies a suggestion using the thread's end offset; `pr.py` sets it to the full length of the
  last anchored line (an offset of 1 would corrupt the line).

## Examples (shape to imitate)

A behavioral finding with a verified fix:

````markdown
**An EV2-named ARM template makes this Eval applicable, but the agent can never read it.**

`whenResourceSignature(DATABASE_RESOURCE)` treats any valid ARM template as a declaration, whatever its file
name, but these patterns only admit `azuredeploy*.json` and `arm-template*.json`. The usual EV2 layout, for
example `ServiceGroupRoot/Templates/Cosmos.Template.json`, is applicable yet opens the session with
`candidateFiles: []`, so the agent can report RBAC-as-code as missing when it exists. Reproduced at
`e69e07ace`: applicable, 0 candidates. `EVAL-AUTHORING.md` (*Applicability*) requires resource-scoped Evals to
pair the predicate with `resourceEvidence`, as `sec_storage_lockdown.ts` does.

**Suggested fix**
```ts
  context: {
    resourceEvidence: DATABASE_RESOURCE,
    filePatterns: [
```
Regression test (fails today, passes with the fix):
```ts
it('lets the agent read an EV2-named ARM template that declares the store', async () => {
  const path = 'ServiceGroupRoot/Templates/Cosmos.Template.json';
  expect(await candidateFilesFor(rbacAsCode, { [path]: armTemplate('Microsoft.DocumentDB/databaseAccounts') }))
    .toContain(path);
});
```
````

A documentation finding that the change makes false:

````markdown
**The note below this table still says an all-N/A or all-error group always blocks the gate, which this
change makes false.**

With every enabled networking member weighted `0` and returning N/A or errors, 1.2.0 now returns `READY` at 100
with no blockers when the other groups pass; the unqualified note at lines 131–132 predicts `NOT READY`.
`docs/enghub/support/troubleshooting.md:142` repeats the same claim.

**Suggested fix**
```markdown
> A Production Readiness group with at least one enabled evaluation with a weight above 0 blocks the gate
> when it has only not applicable or errored results.
```
Apply the same qualifier to `troubleshooting.md:142`.
````

## Replies on existing threads

- Follow up in an existing thread only when you can prove its fix is incomplete or regressed; quote the
  remaining failing case and the missing piece of the fix (`pr.py reply` requires a **Suggested fix**).
- When re-reviewing your own thread and the fix is verified, resolve it without a comment (or with one short
  line such as "Verified in iteration 5." if the platform needs a reply to resolve).
