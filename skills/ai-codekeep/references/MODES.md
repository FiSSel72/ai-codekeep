# Verbosity modes

ai-codekeep is silent by default in any repo that hasn't opted in — no mode
file means `off`. Set the mode with the skill's CLI: `mode <level>` (see the
"The CLI" section of [SKILL.md](../SKILL.md)).

Every mode uses at most two trailer lines, ever: the compact
`Ai-Codekeep-Ledger:` field-value trailer, and a plain-text `Change-Reason:`
line. What escalates across modes is which *fields* go into that one
trailer value — never a growing wall of separate lines. See
[DATA-MODEL.md](DATA-MODEL.md#commit-trailer-ai-codekeep-ledger) for
the exact field grammar.

Modes change what the *agent* writes and does. The CLI derives the ledger
the same way in every mode except `off`, where it records nothing at all —
so a richer mode means richer trailers to derive from, not a different
ledger format.

| Mode | Commit trailer | Inline code comments | Merge summary | Blocks on missing reason / new hotspot? |
|---|---|---|---|---|
| `off` | none — and the CLI records nothing, even if a hook is installed | none | none | no |
| `minimal` | `Ai-Codekeep-Ledger: ai=N` only, no `Change-Reason` line | never | none | no |
| `standard` (default once enabled) | `Ai-Codekeep-Ledger: ai=N;class=...;incident=...` + `Change-Reason:` | never | one-paragraph AI-share delta, informational | no — falls back to `Change-Reason: unspecified` |
| `verbose` | same fields as `standard` | provenance comment on newly AI-written blocks only, never on edits to existing human code | full hotspot list, informational | no — same fallback as `standard` |
| `audit` | same fields plus `model=...;session=...` | on all touched blocks | full report, blocking | yes — asks the user before committing/merging |

Inference from other tools' disclosures (`infer on`) is a separate,
independent setting — see
[DATA-MODEL.md](DATA-MODEL.md#inference-from-other-tools-ai-disclosures).

## Design intent

- Escalating a mode should only ever *add* detail, never change the meaning
  of an existing field, so old ledger entries stay valid after a mode change.
- Inline code comments are opt-in and start disabled even at `standard`
  because they're the part of this system most likely to rot — a comment
  saying "AI wrote this" next to a line a human has since rewritten twice is
  actively misleading. The commit trailers are the source of truth;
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
- The trailer never grows past two lines, even at `audit`. It's the
  durable record, but it lives in other people's commit messages — a wall
  of provenance trailers is exactly the squash-merge/clean-history
  disruption this system is supposed to avoid causing in adopting teams.
  Escalating detail goes into more *fields* on the one trailer line, never
  into more lines.
