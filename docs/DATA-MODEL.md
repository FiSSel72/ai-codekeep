# Data model

Three files live under `.ai-provenance/` at the repo root. All are plain
JSON, diffable, and safe to commit — whether you commit them or
`.gitignore` them is a team choice (see [SECURITY.md](../SECURITY.md) if
`reason` text might ever contain sensitive detail).

## `.ai-provenance/config.json`

```json
{
  "mode": "standard",
  "ask_for_commit_message": false,
  "updated": "2026-07-09T12:00:00.000Z"
}
```

`ask_for_commit_message` (default `false`) controls whether the agent
drafts the commit subject/body itself, or asks the user for it first and
uses it verbatim before appending the trailer — see
[SKILL.md](../skills/ai-codekeep/SKILL.md#commit-message-authorship).

## `.ai-provenance/state.json`

```json
{ "last_processed": "369add62ba9fd676e0d21c8317cfe7ce949e69b6" }
```

Tracks the last commit `ai-codekeep update` has seen, so a bare `update`
(no `--range`/`--commit`) resumes from there — or backfills the entire
history on the very first run, when no state exists yet.

## `.ai-provenance/ledger.json`

One entry per file path, keyed by path relative to repo root.
`last_ai_commit_at` is a Unix timestamp (seconds) taken from the commit's
author date (`git show --format=%at`); `ai-codekeep report` derives
`days_since_ai_touch` from it at read time rather than storing a
constantly-stale precomputed value:

```json
{
  "src/auth/session.ts": {
    "ai_share": 0.71,
    "last_touched_by": "human",
    "last_ai_commit_at": 1751500000,
    "confidence": "self-attested",
    "total_lines_seen": 184,
    "fix_count": 3,
    "revert_count": 0,
    "incident_count": 1,
    "risk_score": 0.64,
    "history": [
      { "commit": "a1b2c3d", "reason": "initial implementation", "class": "feature", "author": "ai", "incident": false },
      { "commit": "d4e5f6a", "reason": "fix race condition (issue #88)", "class": "bugfix-of-ai-code", "author": "human", "incident": true }
    ]
  }
}
```

## Commit trailer: Ai-Codekeep-Ledger

This is the *only* place ai-codekeep writes into a commit message, and it's
a write-only signal, not a record — the moment `bin/ledger.mjs update` reads
it, the data it describes lives in `ledger.json` above, and the trailer is
disposable. Never treat the commit message as the source of truth for
"what does ai-codekeep think about this file"; treat the ledger as that.
This is deliberate: a growing block of provenance trailer lines is exactly
the kind of commit-message noise that disrupts teams with clean-history or
squash-merge conventions, so the trailer stays capped at two lines,
regardless of mode.

Two trailer lines, at most:

```
Ai-Codekeep-Ledger: ai=82;class=bugfix-of-ai-code;incident=false
Change-Reason: fix null-deref reported in issue #412
```

`Ai-Codekeep-Ledger` is a single `;`-separated `key=value` list — never
multiple separate trailer lines, so escalating detail across modes (see
[MODES.md](MODES.md)) only ever adds fields to this one value, it doesn't
add new lines:

| Field | Meaning | Present from |
|---|---|---|
| `ai` | AI-authored percentage for this commit (0-100) | `minimal` |
| `class` | `feature`/`refactor`/`bugfix`/`bugfix-of-ai-code`/`revert` | `standard` |
| `incident` | `true` only if genuinely tied to a production incident, otherwise omitted/`false` | `standard` |
| `model` | model identifier, e.g. `claude-sonnet-5` | `audit` |
| `session` | opaque session/prompt reference for full traceability | `audit` |

`Change-Reason` is plain free text, not part of the compact trailer — a
reason is meant to be read as prose, not parsed, so it stays as ordinary
human-readable content rather than being packed into `key=value` form.

## Interop with git-ai / whogitit

`bin/ledger.mjs` checks `refs/notes/ai` and `refs/notes/whogitit` for each
commit before falling back to trailers. Neither tool's schema is assumed
fixed — `notesFileShare()` in `bin/ledger.mjs` looks for a handful of
plausible field names (`files`, `attribution`, `lines`, each with an
`aiShare`/`ai_share` field) and falls back to the trailer-based estimate if
none match. If you're on a fork of either tool with a different notes
schema, that's the one function to adjust.
