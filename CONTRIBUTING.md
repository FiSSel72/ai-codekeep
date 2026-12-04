# Contributing

This is a young project. The risk score formula, the modes, and the notes
support are all first versions, and
[METRICS.md](skills/ai-codekeep/references/METRICS.md) says so where it
matters. If you've run ai-codekeep on a real repo for a while and your data
suggests better constants or weighting, that's the most useful thing you can
contribute right now.

## Local development

```
node skills/ai-codekeep/scripts/ledger.mjs status    # run from inside any git repo
node skills/ai-codekeep/scripts/ledger.mjs mode standard
node skills/ai-codekeep/scripts/ledger.mjs update
node skills/ai-codekeep/scripts/ledger.mjs report
claude plugin validate .                             # checks the plugin manifests
```

There's no build step and nothing to install. The CLI runs directly on Node 18
or newer. The repo's conventions are in [AGENTS.md](AGENTS.md), for people and
agents alike. The most important one: `skills/ai-codekeep/` must stay
self-contained, because installers copy only that folder.

## Tests

`npm test` runs the end-to-end tests with Node's built-in test runner. Each
test creates a throwaway git repository in your temp folder, so it's safe to
run anywhere. Please add a test with every bug fix and feature.

## Adding an AI identity

If `infer` doesn't recognize an AI tool, add it to
`skills/ai-codekeep/assets/ai-identities.json`. In your PR, show how the tool
actually signs its commits, for example an author line or a `Co-authored-by:`
line from a real commit. Make sure the pattern can't match a real person. If
the tool's name is also a common first name, match its noreply email or bot
account instead of the name. Then add a case to the inference test.

## Before opening a PR

- If you change the ledger format, update
  `skills/ai-codekeep/references/DATA-MODEL.md` in the same PR and bump the
  version everywhere it appears (AGENTS.md lists the places).
- Add a line to `CHANGELOG.md` for anything users will notice.
- If you change what a mode does, update the table in
  `skills/ai-codekeep/references/MODES.md`. That table is the reference, not
  the code comments.
