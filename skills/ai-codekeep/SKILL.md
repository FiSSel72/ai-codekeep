---
name: ai-codekeep
description: Tracks the share of AI- vs human-written code per file and links it to downstream bugs, reverts, and rework so AI-heavy hotspots surface as a quality signal. Maintains a git-native ledger (commit trailers + .ai-provenance/ledger.json) instead of inline comments. Use whenever committing in a repo that has adopted ai-codekeep, when asked to report AI code share or risk hotspots, when merging a branch, or when asked to change tracking verbosity.
---

# ai-codekeep

Keep a record of who actually wrote the code — agent or human — and whether that
code held up. Attribution without a quality feedback loop is just trivia; this
skill exists to turn "82% AI-written" into "82% AI-written and it's the file
with the most reverts this month."

## Principles

1. **Ledger and trailers over inline comments.** Default storage is a commit
   trailer plus one entry in `.ai-provenance/ledger.json`. Never scatter
   "written by AI" comments through source files unless the active mode is
   `verbose` or `audit` (see [docs/MODES.md](../../docs/MODES.md)) — inline
   provenance comments rot and clutter diffs faster than they help.
2. **Self-attestation, not detection.** Never try to *guess* whether existing
   code was AI-written by its style. Only record attribution for changes you
   yourself are making this session. If `git-ai` or `whogitit` notes already
   exist in the repo, read and reuse that data instead of re-deriving it —
   see interop below.
3. **Never fabricate a reason.** A change's reason is either inferred from a
   linked issue/PR/failing test, taken from the user's own words, or asked
   for explicitly. Do not invent plausible-sounding justifications.
4. **Weight by change, not raw lines.** When computing AI share, weight by
   diff hunks / functions touched this session, not total LOC — reformatting
   or generated boilerplate should not inflate the percentage.

## Before committing

1. Determine the current mode: read `.ai-provenance/config.json` (`mode`
   field). If the file doesn't exist, treat the repo as `off` and do nothing
   below — do not create ai-codekeep files in a repo that hasn't opted in.
2. If mode is not `off`:
   - Compute this commit's AI share: (lines/hunks you authored this session)
     / (total changed lines), per touched file.
   - Determine the change reason and class:
     - Look for a linked issue/PR number or failing test name in the
       conversation or branch name first.
     - If this change modifies a file whose ledger entry has
       `last_touched_by: "ai"` and the class is a fix, set
       `Change-Class: bugfix-of-ai-code` — this is the signal the whole
       system exists to produce.
     - If no reason can be inferred:
       - At `standard` or `verbose`, set `Change-Reason: unspecified` and
         commit anyway — don't interrupt the commit to ask. A forced prompt
         on an unpredictable subset of commits is exactly the kind of flow
         interruption this system should avoid introducing.
       - At `audit`, **ask the user** for a one-line reason before
         committing and do not skip silently — a team on `audit` has
         explicitly opted into that cost.
   - Append trailers to the commit message per the current mode's trailer
     detail (see MODES.md). Example at `standard`:
     ```
     AI-Authored: 82%
     AI-Model: claude-sonnet-5
     Change-Reason: fix null-deref reported in issue #412
     Change-Class: bugfix-of-ai-code
     ```
     If this commit is genuinely resolving a production incident (not just
     a routine bugfix), add `Incident-Linked: true` — this feeds a
     DORA-style Change-Failure-Rate-by-attribution number in reports (see
     [docs/METRICS.md](../../docs/METRICS.md)) and should be used sparingly
     and honestly, not on every bugfix.
   - Run `node bin/ledger.mjs update --commit HEAD` (or the equivalent path
     to the installed copy) after the commit to update
     `.ai-provenance/ledger.json`.

## On merge

If mode is `standard` or higher and you are performing the merge yourself:
before finalizing, run `node bin/ledger.mjs report --range <base>..<head>` and
write its summary (AI-share delta, new/worsened hotspots, net fix-count of
AI-authored code since the branch point) into the merge commit body.

At `standard`/`verbose` this is informational only — name any new hotspot in
the summary, but complete the merge without blocking on it. At `audit`,
treat a newly-created hotspot as a real gate: stop and confirm with the user
before completing the merge.

## When asked for a report

Run `node bin/ledger.mjs report` (add `--json` if the user wants raw data,
`--top N` to limit the hotspot list) and present the risk-sorted file list,
not just the aggregate percentage — the aggregate number is the least useful
part of the output.

## Interop with git-ai / whogitit

Before treating a file as needing self-attestation from scratch, check for
`refs/notes/ai` or `refs/notes/whogitti` on the current commit. If present,
`bin/ledger.mjs` already reads them automatically — you don't need to do
anything extra, just don't overwrite that data with a lower-confidence guess.

## Mode changes

If the user asks to change verbosity, update `.ai-provenance/config.json`
via `node bin/ledger.mjs mode <level>` rather than hand-editing JSON, so the
change itself gets recorded.
