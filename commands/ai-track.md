---
description: Show ai-codekeep status for the current repo (mode, files tracked).
---

Run `node bin/ledger.mjs status` (resolve the path to wherever ai-codekeep was
installed in this project — check `.claude/ai-codekeep/bin/ledger.mjs` first,
then a local `node_modules/.bin/ai-codekeep`, then a global `ai-codekeep` on
PATH). Report the current mode and tracked file count to the user in one or
two sentences. If `.ai-provenance/config.json` doesn't exist, tell the user
ai-codekeep isn't initialized in this repo yet and offer to run
`node bin/ledger.mjs mode standard` to turn it on.
