# Data model

**The source of truth is the commit history itself** — the
`Ai-Codekeep-Ledger` trailers (and git-ai/whogitit notes, where present)
that travel with every commit. Commits merge, rebase, push, and clone
because git already knows how to do that; nothing ai-codekeep stores can
get out of sync with them, because everything ai-codekeep stores is
*derived from* them.

Three files live under `.ai-codekeep/` at the repo root, split by role:

- **`config.json` — committed.** The team's shared settings (mode,
  ask-for-message, inference). The only file meant to be pushed.
- **`ledger.json` and `state.json` — local caches, never committed.**
  Deterministically rebuilt from commit history: same history and same
  settings in, same ledger out — regardless of the order commits were
  ingested in — so two clones can't disagree and there is nothing to
  merge-conflict. ai-codekeep writes a `.ai-codekeep/.gitignore` covering
  both the first time it runs, so this is enforced automatically. If a
  cache ever seems wrong (heavy rebases, stats accumulated from abandoned
  branches), `ai-codekeep update --rebuild` throws it away and re-derives
  from the current branch's history.

See [SECURITY.md](https://github.com/FiSSel72/ai-codekeep/blob/master/SECURITY.md) if `reason` text might ever contain
sensitive detail — reasons live in commit messages, so they go wherever
your commits go.

## `.ai-codekeep/config.json`

```json
{
  "mode": "standard",
  "ask_for_commit_message": false,
  "infer_ai_identities": false,
  "extra_ai_identities": [],
  "updated": "2026-07-09T12:00:00.000Z"
}
```

`ask_for_commit_message` (default `false`) controls whether the agent
drafts the commit subject/body itself, or asks the user for it first and
uses it verbatim before appending the trailer — see
[SKILL.md](../SKILL.md).

`infer_ai_identities` (default `false`) and `extra_ai_identities` control
inference from other tools' AI disclosures — see
[Inference](#inference-from-other-tools-ai-disclosures) below. Because this
file is committed, every clone applies the same rules and derives the same
ledger.

## `.ai-codekeep/state.json`

```json
{
  "schema": 2,
  "last_processed": "369add62ba9fd676e0d21c8317cfe7ce949e69b6",
  "processed": [
    "1c0ffee4a1b2c3d4e5f60718293a4b5c6d7e8f90",
    "369add62ba9fd676e0d21c8317cfe7ce949e69b6"
  ]
}
```

`processed` is the full set of commits ever ingested, and it's what makes
`update` idempotent: re-running it on a commit that's already in the ledger
is a no-op, so overlapping triggers (a `post-commit` hook *and* an agent
both running `update --commit HEAD`) can't double-count anything. It grows
by one 40-char SHA per commit — negligible for years of typical history.

`last_processed` is only an optimization: it marks how far a *bare*
`update` has caught up, so the next one can scan `last_processed..HEAD`
instead of the whole log. Targeted `--commit`/`--range` runs never advance
it — they only looked at the commits they were given. If the commit it
points at is rewritten away (rebase, squash, amend), `update` warns and
rescans the full history; the `processed` set keeps that rescan from
double-counting the commits that survived.

`schema` is the cache layout version. A cache from an older ai-codekeep
version is rebuilt from history automatically on the next `update`, even a
targeted one — upgrading never needs a manual step.

## `.ai-codekeep/ledger.json`

One entry per file path, keyed by path relative to repo root (renamed
files continue under their new path). Each `history` entry is one commit
that touched the file: its committer date (`at`, Unix seconds), lines
changed (`lines`), attributed `share` (or `null` when there was no
evidence, which counts as human), and how that was determined (`source`).

**Every other field is recomputed from `history` after each update**, with
entries ordered by committer date (SHA breaks ties within one second). So
`last_touched_by` is the author of the *newest* commit, not of whichever
commit happened to be ingested last — a hook recording today's commit
before a backfill, or a merge bringing in older commits, yields exactly what
`update --rebuild` would. `ai_share` is the line-weighted average of every
entry's share. `last_ai_commit_at` is the newest AI-authored entry's `at`;
`report` derives `days_since_ai_touch` from it at read time rather than
storing a constantly-stale value:

```json
{
  "src/auth/session.ts": {
    "ai_share": 0.71,
    "last_touched_by": "human",
    "last_ai_commit_at": 1751400000,
    "confidence": "self-attested",
    "total_lines_seen": 184,
    "fix_count": 1,
    "revert_count": 0,
    "incident_count": 1,
    "risk_score": 0.13,
    "history": [
      { "commit": "a1b2c3d", "at": 1751400000, "lines": 160, "share": 0.82, "author": "ai", "source": "trailer", "class": "feature", "incident": false, "reason": "initial implementation" },
      { "commit": "d4e5f6a", "at": 1751500000, "lines": 24, "share": 0, "author": "human", "source": "trailer", "class": "bugfix-of-ai-code", "incident": true, "reason": "fix race condition (issue #88)" }
    ]
  }
}
```

## Commit trailer: Ai-Codekeep-Ledger

This is the *only* place ai-codekeep writes into a commit message, and it's
the durable record: it merges, pushes, and clones with the commit it
belongs to, which is exactly why the derived caches above can be local and
disposable. Query the ledger (that's what it's for — nobody should be
grepping commit messages for stats), but understand that the trailer is
what actually persists and travels; the ledger can always be rebuilt from
it. And because the trailer lives in commit messages, it stays deliberately
tiny: a growing block of provenance trailer lines is exactly the kind of
commit-message noise that disrupts teams with clean-history or squash-merge
conventions, so it's capped at two lines, regardless of mode.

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
| `model` | model identifier in `provider/model` form, e.g. `openai/gpt-5`, `google/gemini-3-pro`, `anthropic/claude-opus-5-5`, `mistral/devstral-2` (the [models.dev](https://models.dev) convention Agent Trace also uses) | `audit` |
| `session` | opaque session/prompt reference for full traceability | `audit` |

`Change-Reason` is plain free text, not part of the compact trailer — a
reason is meant to be read as prose, not parsed, so it stays as ordinary
human-readable content rather than being packed into `key=value` form.

## Interop with git-ai / whogitit

`scripts/ledger.mjs` checks `refs/notes/ai` and `refs/notes/whogitit` for each
commit before falling back to trailers. Neither tool's schema is assumed
fixed — `notesFileShare()` in `scripts/ledger.mjs` looks for a handful of
plausible field names (`files`, `attribution`, `lines`, each with an
`aiShare`/`ai_share` field) and falls back to the trailer-based estimate if
none match. If you're on a fork of either tool with a different notes
schema, that's the one function to adjust.

## Inference from other tools' AI disclosures

Off by default; `infer on` enables it. Many tools and models will never
follow this skill — cloud agents that commit on their own, editors that add
a co-author line, contributors on another agent entirely. Inference lets
the ledger count their work from what they already declare, instead of
recording it as human.

It only applies to a commit with no `ai=` attestation (an explicit trailer
always wins, and git-ai/whogitit notes win over both). Checked in order,
first match wins:

| Signal | `source` | Assumed share | Why |
|---|---|---|---|
| Commit author is an AI identity | `agent-author` | 100% | The agent wrote and committed the change itself (cloud agents such as Copilot's coding agent, Jules, Devin, Codex) |
| Any `Assisted-by:` trailer | `assisted-by` | 50% | The disclosure trailer used by the Linux kernel, Fedora, LLVM and others; it says AI helped, not how much |
| `Co-authored-by:` or `Generated-by:` naming an AI identity | `co-authored-by` | 50% | Added by many agents (Claude Code, Aider, Cursor, Gemini CLI, …); also used for humans, so only known AI identities count |

The 50% is an assumption, not a measurement — these trailers say AI was
involved but not how much — which is why such entries get `confidence:
"inferred"`, why `report` states how many commits rest on inference, and
why they export to Agent Trace as `mixed` rather than `ai`.

Identities live in [assets/ai-identities.json](../assets/ai-identities.json):
case-insensitive regexes matched against `Name <email>`, covering 20+
vendors. They favour precision: names that are also common human first
names (Claude, Devin, Jules, Kimi, Junie) match only by noreply email or bot
account, and non-AI automation (dependabot, renovate) is excluded. Add your
own with `infer add <regex>` (stored in `extra_ai_identities`); `infer list`
shows everything active. Turning inference on or off, or changing patterns,
rebuilds the local ledger so the whole history follows one rule. Since the
built-in list ships with the skill, clones on different skill versions can
disagree — pin the version (for example via `npx skills`' lock file) if that
matters to your team.

Each ledger `history` entry records its `source`: `notes`, `trailer`,
`agent-author`, `assisted-by`, `co-authored-by`, or `null` (no evidence,
counted as human). The ledger never stores which identity matched.

## Export: Agent Trace

[Agent Trace](https://agent-trace.dev) is an open specification (v0.1, RFC,
January 2026) for recording AI code attribution, backed by Cursor, Cognition,
git-ai, Vercel, and others. It defines a record format but deliberately not
where records are stored, so ai-codekeep doesn't change its own storage —
it exports on demand:

```
ledger.mjs export --agent-trace [--range A..B]   # JSON Lines on stdout
```

One record per commit that added lines. How ai-codekeep data maps onto it:

| Agent Trace field | Filled from |
|---|---|
| `version` | `"0.1"` (the schema's version pattern is `major.minor`) |
| `id` | name-based UUID derived from the commit SHA, so re-exports are stable |
| `timestamp` | commit author date |
| `vcs` | `{ "type": "git", "revision": <full SHA> }` |
| `tool` | `{ "name": "ai-codekeep", "version": <CLI version> }` |
| `files[].conversations[].ranges` | exact line ranges the commit **added**, from `git show --unified=0` |
| `contributor.type` | `ai=100` → `ai`, `ai=0` → `human`, anything between → `mixed`, no attestation → `unknown`; with inference on, agent-authored → `ai` and assisted/co-authored → `mixed` |
| `contributor.model_id` | the trailer's `model=` field, when present |
| `metadata["ai-codekeep"]` | `class`, `incident`, `reason`, `session` from the trailers; `inferred_from` and `inferred_via` (the AI tool identity) for inferred commits |

Two honest limits: attribution is per commit (one `ai=` share), so every
range in a commit carries the same contributor; and commits with no
attestation export as `unknown` — Agent Trace has that category, so the
export uses it rather than guessing `human` the way the local ledger does.
Merge commits and pure deletions produce no ranges and are skipped.
