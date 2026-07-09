# Verbosity modes

ai-codekeep is silent by default in any repo that hasn't opted in — no mode
file means `off`. Set the mode with `/ai-track-mode <level>` or
`node bin/ledger.mjs mode <level>`.

| Mode | Commit trailers | Ledger detail | Inline code comments | Merge summary | Blocks on missing reason / new hotspot? |
|---|---|---|---|---|---|
| `off` | none | none | none | none | no |
| `minimal` | `AI-Authored: N%` only | file entry, no history | never | none | no |
| `standard` (default once enabled) | full trailers (`AI-Authored`, `AI-Model`, `Change-Reason`, `Change-Class`) | full history + risk score | never | one-paragraph AI-share delta, informational | no — falls back to `Change-Reason: unspecified` |
| `verbose` | full trailers | full history | provenance comment on newly AI-written blocks only, never on edits to existing human code | full hotspot diff, informational | no — same fallback as `standard` |
| `audit` | full trailers + session/prompt reference | full history, per-hunk | on all touched blocks | full report + risk trend, blocking | yes — asks the user before committing/merging |

## Design intent

- Escalating a mode should only ever *add* detail, never change the meaning
  of an existing field, so old ledger entries stay valid after a mode change.
- Inline code comments are opt-in and start disabled even at `standard`
  because they're the part of this system most likely to rot — a comment
  saying "AI wrote this" next to a line a human has since rewritten twice is
  actively misleading. The ledger's `history` array is the source of truth;
  comments are a convenience surfaced only when a team has explicitly asked
  for one.
- `off` must be fully inert: no files created, no trailers added, no
  prompting. A repo that hasn't run `ai-codekeep mode <level>` at least once
  should be indistinguishable from a repo that never installed the skill.
- Only `audit` ever blocks a commit or merge. Interrupting the developer to
  ask for a reason, or halting a merge over a hotspot, is a real flow/
  cognitive-load cost — reserving it for the one mode a team explicitly
  chose for that tradeoff, rather than defaulting to it at `standard`,
  follows the DevEx framework's warning against taxing flow for the sake of
  a metric.
