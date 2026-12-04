# Contributing

This is a young project — the risk-score formula, mode ladder, and notes
interop in particular are all first-pass heuristics documented as such in
[METRICS.md](skills/ai-codekeep/references/METRICS.md). If you've run this against a real repo
for a while and have data suggesting different constants or a better
weighting, that's the most useful kind of contribution right now.

## Local dev

```
node skills/ai-codekeep/scripts/ledger.mjs status      # from inside any git repo
node skills/ai-codekeep/scripts/ledger.mjs mode standard
node skills/ai-codekeep/scripts/ledger.mjs update
node skills/ai-codekeep/scripts/ledger.mjs report
claude plugin validate .                               # check the plugin manifests
```

No build step, no dependencies to install — the CLI runs directly under
Node 18+. Repo conventions for humans and agents alike are in
[AGENTS.md](AGENTS.md); the most important one is that `skills/ai-codekeep/`
must stay self-contained, because installers copy only that folder.

## Tests

`npm test` runs the end-to-end suite with Node's built-in test runner. Each
test builds a throwaway git repository in your OS temp directory, so it's
safe to run anywhere. Add a test with every bug fix or feature.

## Adding an AI identity

If an AI tool isn't recognised by `infer`, add it to
`skills/ai-codekeep/assets/ai-identities.json`. In the PR, include evidence
of how the tool actually signs commits (an author line or `Co-authored-by:`
trailer from a real commit), and make sure the pattern can't match a
person: names that are also human first names must be matched by
noreply email or bot account only. Add a case to the inference test.

## Before opening a PR

- If you change the ledger schema, update `skills/ai-codekeep/references/DATA-MODEL.md` in the same
  PR and bump the version everywhere it appears (see AGENTS.md).
- Add an entry to `CHANGELOG.md` for anything user-visible.
- If you change what a mode level does, update the table in
  `skills/ai-codekeep/references/MODES.md` — it's meant to be the single source of truth, not the
  code comments.
