---
name: ai-codekeep
description: Tracks the share of AI- vs human-written code per file and links it to downstream fixes, reverts, and incidents, so AI-heavy hotspots surface as a code-quality signal. Records attribution as one compact git commit trailer and derives a local ledger from history. Use when committing or merging in a repo that has adopted ai-codekeep, when asked about AI code share, AI-authored hotspots, or AI attribution, when exporting Agent Trace records, or when asked to enable, configure, or check ai-codekeep tracking.
license: MIT
compatibility: Requires git and Node.js 18+. Works with any agent that supports Agent Skills.
metadata:
  author: FiSSel72
  version: "0.3.0"
  repository: https://github.com/FiSSel72/ai-codekeep
---

# ai-codekeep

Keep a record of who actually wrote the code — agent or human — and whether that
code held up. Attribution without a quality feedback loop is just trivia; this
skill exists to turn "82% AI-written" into "82% AI-written and it's the file
with the most reverts this month."

## The CLI

Everything mechanical goes through one script that ships inside this skill:
`scripts/ledger.mjs`, relative to this skill's directory. Run it with Node
from the repository root:

```
node <this-skill's-directory>/scripts/ledger.mjs <command>
```

If an `ai-codekeep` command is already on PATH (the npm package and the
Claude Code plugin provide one), `ai-codekeep <command>` is equivalent.
Commands: `status`, `mode`, `ask-for-message`, `infer`, `update`, `report`,
`hook`, `export`.
Run it with no arguments for usage.

## Principles

1. **Commits are the log; the ledger is a local index built from them.** A
   commit gets one compact `Ai-Codekeep-Ledger:` trailer plus a
   `Change-Reason:` line — nothing else. Those trailers are the durable
   record: they merge, push, and clone with the commits they belong to.
   `.ai-codekeep/ledger.json` is the queryable view derived from them —
   answer questions from the ledger, but never commit it (it's a local
   cache, auto-gitignored; only `config.json` is shared). Never scatter
   "written by AI" comments through source files unless the active mode is
   `verbose` or `audit` (see [references/MODES.md](references/MODES.md)) —
   inline provenance comments rot and clutter diffs faster than they help.
2. **Self-attestation, not detection.** Never try to *guess* whether existing
   code was AI-written by its style. Only record attribution for changes you
   yourself are making this session. The one exception is opt-in and works
   from declarations, never from code: with `infer on`, the CLI counts
   commits that other tools disclosed as AI-assisted (see "When asked
   about it").
3. **Never fabricate a reason.** A change's reason is either inferred from a
   linked issue/PR/failing test, taken from the user's own words, or asked
   for explicitly. Do not invent plausible-sounding justifications.
4. **Weight by change, not raw lines.** When computing AI share, weight by
   diff hunks / functions touched this session, not total LOC — reformatting
   or generated boilerplate should not inflate the percentage.

## Before committing

1. Read `.ai-codekeep/config.json` (`mode` and `ask_for_commit_message`).
   If it doesn't exist, the repo hasn't opted in: treat it as `off` and do
   nothing below — never create ai-codekeep files in a repo on your own.
2. If mode is not `off`:
   - If `ask_for_commit_message` is `true`, ask the user for the commit
     subject/body *before* drafting anything, and use it verbatim — no
     rewriting or "cleaning up" (a user who answers `wip: updated 1 2 3` gets
     exactly that, trailers appended after). If `false` (the default), draft
     the message yourself as you normally would.
   - Compute this commit's AI share: (lines/hunks you authored this session)
     / (total changed lines).
   - Determine the change reason and class:
     - Look for a linked issue/PR number or failing test name in the
       conversation or branch name first.
     - If this change fixes a file whose ledger entry has
       `last_touched_by: "ai"`, use `class=bugfix-of-ai-code` — this is the
       signal the whole system exists to produce.
     - If no reason can be inferred: at `standard` or `verbose`, write
       `Change-Reason: unspecified` and commit anyway — don't interrupt the
       user to ask. At `audit`, **ask** for a one-line reason first; a team on
       `audit` has explicitly opted into that cost.
   - Append the trailers per the mode's field set
     ([references/DATA-MODEL.md](references/DATA-MODEL.md) has the grammar).
     Example at `standard`:
     ```
     Ai-Codekeep-Ledger: ai=82;class=bugfix-of-ai-code;incident=false
     Change-Reason: fix null-deref reported in issue #412
     ```
     At `audit`, also add `model=` with your own model id in `provider/model`
     form (e.g. `openai/gpt-5`, `google/gemini-3-pro`, `anthropic/claude-opus-5-5`).
     Your own explicit trailer always takes precedence over anything the CLI
     could infer, so write it even if your harness already adds a co-author
     line.
     Set `incident=true` only when the commit resolves a real production
     incident, never for routine bugfixes — it feeds an incident-rate metric
     that is only meaningful if used honestly.
3. After the commit, run `update --commit HEAD` to ingest it into the local
   ledger. It's idempotent, so it's harmless if the repo's post-commit hook
   already did it.

### Coexisting with other trailers

Keep all trailers in one contiguous block at the end of the message, so
`git interpret-trailers` and other tooling parse them. ai-codekeep's trailers
are additive: never remove or replace others. Keep any `Co-authored-by:` or
`Assisted-by:` line your agent or the project's AI-contribution policy
requires — ai-codekeep doesn't replace a project's disclosure rules. Never
add a `Signed-off-by:` on the user's behalf; certifying authorship is theirs
to do.

## On merge

If mode is `standard` or higher and you are performing the merge yourself,
run `update`, then `report --range <base>..<head>`, and write its summary
(AI share of the branch's changes, new or worsened hotspots, fixes of
AI-authored code) into the merge commit body. At `standard`/`verbose` this is
informational: name any new hotspot, but don't block. At `audit`, a newly
created hotspot is a gate: stop and confirm with the user before merging.

## When asked about it

- **Status:** run `status` and summarize mode, ask-for-message, inference,
  and tracked file count in a sentence or two. If the repo isn't enabled, say so and
  offer to enable it.
- **Enable or change verbosity:** run `mode <off|minimal|standard|verbose|audit>`
  rather than editing JSON. Explain what changes at the new level, using
  [references/MODES.md](references/MODES.md). On first enable, offer
  `hook install` — a post-commit hook keeps the ledger current regardless of
  which agent or person commits.
- **Message authorship:** `ask-for-message <on|off>` toggles whether you ask
  the user for commit messages instead of drafting them (no argument prints
  the setting).
- **Inference from other tools' disclosures:** `infer <on|off>` (off by
  default). When on, a commit without an `ai=` trailer still counts as
  AI-assisted if an AI agent is its author or it carries `Assisted-by:` or
  an AI `Co-authored-by:` — covering tools and models that don't follow this
  skill. Mention that shares for those are assumptions (agent-authored 100%,
  assisted 50%) and that `report` says how many commits rely on them.
  `infer list` shows the built-in vendor identities; `infer add <regex>`
  covers an in-house bot or a tool missing from the list.
- **Report:** run `report` (`--json` for raw data, `--top N` to limit,
  `--range A..B` for what one branch or range changed). Lead
  with the risk-sorted hotspot list and any unreviewed AI debt; the aggregate
  percentage is the least useful number in it. Metric definitions are in
  [references/METRICS.md](references/METRICS.md).
- **Export:** `export --agent-trace [--range A..B]` writes
  [Agent Trace](https://agent-trace.dev) records as JSON Lines to stdout,
  for tools that consume that open attribution format.

## Interop

The ledger already reads line-level attribution notes from git-ai
(`refs/notes/ai`) and whogitit (`refs/notes/whogitit`) when they exist, and
prefers them over trailer estimates — don't overwrite that data with a
lower-confidence guess. Details in
[references/DATA-MODEL.md](references/DATA-MODEL.md).
