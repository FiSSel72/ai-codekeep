# Data model

Two files live under `.ai-provenance/` at the repo root. Both are plain JSON,
diffable, and safe to commit — whether you commit them or `.gitignore` them
is a team choice (see [SECURITY.md](../SECURITY.md) if `reason` text might
ever contain sensitive detail).

## `.ai-provenance/config.json`

```json
{
  "mode": "standard",
  "updated": "2026-07-09T12:00:00.000Z"
}
```

## `.ai-provenance/state.json`

```json
{ "last_processed": "369add62ba9fd676e0d21c8317cfe7ce949e69b6" }
```

Tracks the last commit `ai-codekeep update` has seen, so a bare `update`
(no `--range`/`--commit`) resumes from there — or backfills the entire
history on the very first run, when no state exists yet.

## `.ai-provenance/ledger.json`

One entry per file path, keyed by path relative to repo root:

```json
{
  "src/auth/session.ts": {
    "ai_share": 0.71,
    "last_touched_by": "human",
    "confidence": "self-attested",
    "total_lines_seen": 184,
    "fix_count": 3,
    "revert_count": 0,
    "risk_score": 0.64,
    "history": [
      { "commit": "a1b2c3d", "reason": "initial implementation", "class": "feature", "author": "ai" },
      { "commit": "d4e5f6a", "reason": "fix race condition (issue #88)", "class": "bugfix-of-ai-code", "author": "human" }
    ]
  }
}
```

## Commit trailers

Parsed from the commit message body, one `Key: value` per line, in whatever
detail the active mode specifies (see [MODES.md](MODES.md)):

```
AI-Authored: 82%
AI-Model: claude-sonnet-5
Change-Reason: fix null-deref reported in issue #412
Change-Class: bugfix-of-ai-code
```

## Interop with git-ai / whogitit

`bin/ledger.mjs` checks `refs/notes/ai` and `refs/notes/whogitit` for each
commit before falling back to trailers. Neither tool's schema is assumed
fixed — `notesFileShare()` in `bin/ledger.mjs` looks for a handful of
plausible field names (`files`, `attribution`, `lines`, each with an
`aiShare`/`ai_share` field) and falls back to the trailer-based estimate if
none match. If you're on a fork of either tool with a different notes
schema, that's the one function to adjust.
