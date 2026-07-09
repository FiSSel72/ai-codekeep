---
description: Change ai-codekeep's tracking verbosity (off, minimal, standard, verbose, audit) for this repo.
argument-hint: <off|minimal|standard|verbose|audit>
---

Run `node bin/ledger.mjs mode $ARGUMENTS`. If no argument was given, run it
with no arguments to print the current mode instead of guessing. After
changing the mode, briefly remind the user what changes at the new level —
see [docs/MODES.md](../docs/MODES.md) for the exact ladder — rather than just
confirming silently.
