---
description: Toggle whether ai-codekeep asks you for the commit message instead of drafting one itself.
argument-hint: <on|off>
---

Run `node bin/ledger.mjs ask-for-message $ARGUMENTS`. If no argument was
given, run it with no arguments to print the current setting instead of
guessing. When turning it on, briefly confirm what changes: on the next
commit in this repo, the agent will ask for your subject/body first and use
it verbatim, appending the usual trailer afterward, instead of drafting the
message itself.
