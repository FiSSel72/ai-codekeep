# Modes

ai-codekeep does nothing in a repo until someone turns it on. Without a config
file, the mode is `off`. Set the mode with the skill's CLI, `mode <level>` (see
"The CLI" in [SKILL.md](../SKILL.md)).

In every mode, a commit gets at most two trailer lines: the compact
`Ai-Codekeep-Ledger:` line and a plain-text `Change-Reason:` line. Higher modes
add *fields* to that one line. They never add more lines. The exact format is
in [DATA-MODEL.md](DATA-MODEL.md#commit-trailer-ai-codekeep-ledger).

Modes change what the agent writes and does. The CLI builds the ledger the same
way in every mode except `off`, where it records nothing at all. A higher mode
means more detail in the trailers, not a different kind of ledger.

| Mode | Commit trailer | Comments in code | Merge summary | Stops to ask about a missing reason or a new hotspot? |
|---|---|---|---|---|
| `off` | None. The CLI records nothing, even if a hook is installed. | None | None | No |
| `minimal` | `Ai-Codekeep-Ledger: ai=N` only, with no `Change-Reason` line | Never | None | No |
| `standard` (the default once enabled) | `Ai-Codekeep-Ledger: ai=N;class=...;incident=...` plus `Change-Reason:` | Never | A short paragraph on the AI share, for information only | No. It writes `Change-Reason: unspecified` instead. |
| `verbose` | Same fields as `standard` | A note on newly AI-written blocks only, never on edits to existing human code | The full list of hotspots, for information only | No, same as `standard` |
| `audit` | Same fields, plus `model=...;session=...` | On every block it touches | The full report, and it blocks the merge | Yes. It asks you before committing or merging. |

Inference from other tools' disclosures (`infer on`) is a separate setting and
works in any mode. See
[DATA-MODEL.md](DATA-MODEL.md#inference-from-other-tools-ai-disclosures).

## Why it works this way

- Moving up a mode only adds detail. It never changes what an existing field
  means, so older ledger entries stay valid after you switch modes.
- Comments in code are off even in `standard`, because they're the part most
  likely to go stale. A comment saying "AI wrote this" next to a line that a
  person has rewritten twice since is worse than no comment. The commit
  trailers are the real record, and comments are an extra for teams that ask
  for them.
- `off` must do nothing: no files, no trailers, no questions. A repo that has
  never run `ai-codekeep mode <level>` should look exactly like one that never
  installed the skill.
- Only `audit` ever stops a commit or merge. Interrupting someone to ask for a
  reason, or holding up a merge over a hotspot, costs focus and time. That
  cost is kept to the one mode a team picks on purpose, instead of being the
  default in `standard`. This follows the DevEx framework's advice not to slow
  people down for the sake of a metric.
- The trailer never grows past two lines, even in `audit`. It's the lasting
  record, but it lives in your team's commit messages, and a wall of trailers
  is exactly the kind of clutter that bothers teams who squash-merge or care
  about clean history. More detail means more fields on the same line, never
  more lines.
