# Data model

The real record is the commit history. Each commit carries an
`Ai-Codekeep-Ledger` trailer, an attest note, or both (and sometimes git-ai or
whogitit notes), and those travel with the commit. Git already knows how to merge,
rebase, push, and clone commits, so nothing ai-codekeep stores can drift out of
sync with them. Everything it stores is built from them.

There are three files in `.ai-codekeep/` at the root of the repo:

- **`config.json` is committed.** It holds the team's shared settings: the
  mode, `ask-for-message`, and inference. It's the only file meant to be
  pushed.
- **`ledger.json` and `state.json` are local caches and never committed.**
  They're rebuilt from commit history, and the same history and settings
  always give the same ledger, whatever order the commits were processed in.
  So two clones can't disagree, and there's nothing to cause merge conflicts.
  The first time ai-codekeep runs, it writes a `.ai-codekeep/.gitignore` that
  excludes both. If a cache ever looks wrong, for example after heavy
  rebasing or after leftover data from branches you've abandoned,
  `ai-codekeep update --rebuild` throws it away and rebuilds it from the
  current branch.

Change reasons live in commit messages, so they go wherever your commits go.
See [SECURITY.md](https://github.com/FiSSel72/ai-codekeep/blob/master/SECURITY.md)
if a reason might ever contain something sensitive.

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

`ask_for_commit_message` (off by default) decides whether the agent writes the
commit message itself, or asks you for it and uses your words exactly before
adding the trailer. See [SKILL.md](../SKILL.md).

`infer_ai_identities` (off by default) and `extra_ai_identities` control
inference from other tools' AI disclosures, described in
[Inference](#inference-from-other-tools-ai-disclosures) below. Since this file
is committed, every clone uses the same rules and builds the same ledger.

`risk_ignore` only appears once you change the ignore list with `ignore add`
or `ignore remove`. Until then the built-in defaults apply. See METRICS.md.

## `.ai-codekeep/state.json`

```json
{
  "schema": 5,
  "last_processed": "369add62ba9fd676e0d21c8317cfe7ce949e69b6",
  "processed": [
    "1c0ffee4a1b2c3d4e5f60718293a4b5c6d7e8f90",
    "369add62ba9fd676e0d21c8317cfe7ce949e69b6"
  ],
  "renames": [
    { "from": "bin/ledger.mjs", "to": "scripts/ledger.mjs", "at": 1751500000 }
  ]
}
```

`renames` lists every rename seen in history. Each update re-applies them in
date order, which keeps a file's history in one place even when older
commits on the old path arrive later, for example from a merge.

`processed` lists every commit that has been added to the ledger. This is what
makes `update` safe to run more than once: a commit that's already in the
ledger is skipped. So if a git hook and an agent both run
`update --commit HEAD`, the commit is still counted once. The list grows by one
40-character SHA per commit, which stays small even after years of history.

`last_processed` is only a shortcut. It marks how far a plain `update` (one
without `--commit` or `--range`) has caught up, so the next run can look at
`last_processed..HEAD` instead of the whole log. Runs with `--commit` or
`--range` never move it, because they only looked at the commits they were
given. If that commit disappears because of a rebase, squash, or amend,
`update` prints a warning and rescans the full history. The `processed` list
keeps the rescan from counting surviving commits twice.

`schema` is the version of the cache layout. If the cache was written by an
older version of ai-codekeep, the next `update` rebuilds it from history
automatically, even a `--commit` run. Upgrading never needs a manual step.

## `.ai-codekeep/ledger.json`

There's one entry per file, keyed by its path from the repo root. A renamed
file keeps its whole history under its current path. A deleted file keeps its
entry, marked `"deleted": true`, so its fixes and incidents still count
towards the project's incident rate, but it's left out of everything else in
the report. Re-creating the file brings it back. A merge commit adds no history
of its own, because the commits on the merged branch already carry its changes.
Each item in `history` is one commit that touched the file, with:

- `at`: the commit date (committer date, Unix seconds)
- `lines`: how many lines changed
- `share`: the AI share for that commit, or `null` when there was no
  evidence (which counts as human)
- `source`: how the share was determined

Every other field is recalculated from `history` after each update. Entries are
sorted by commit date, and the SHA breaks ties between commits made in the same
second. That means `last_touched_by` comes from the newest commit, not from
whichever commit happened to be processed last. A hook that records today's
commit before older history is backfilled, or a merge that brings in older
commits, gives exactly the same result as `update --rebuild`.

`ai_share` is the average share across all entries, weighted by lines
changed. `last_ai_commit_at` is the date of the newest AI-written entry.
`report` works out `days_since_ai_touch` from it when you run it, rather than
storing a number that would go stale. The risk score isn't stored either, for
the same reason (see METRICS.md):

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
    "history": [
      { "commit": "a1b2c3d", "at": 1751400000, "lines": 160, "share": 0.82, "author": "ai", "source": "trailer", "class": "feature", "incident": false, "reason": "initial implementation" },
      { "commit": "d4e5f6a", "at": 1751500000, "lines": 24, "share": 0, "author": "human", "source": "trailer", "class": "bugfix-of-ai-code", "incident": true, "reason": "fix race condition (issue #88)" }
    ]
  }
}
```

## Commit trailer: Ai-Codekeep-Ledger

This trailer is the only thing ai-codekeep writes into a commit message, and
it's the part that lasts. It moves with the commit through merges, pushes, and
clones, which is why the caches above can stay local and be thrown away. Use
the ledger to answer questions (nobody should be searching commit messages for
numbers), but remember the trailer is what actually persists. The ledger can
always be rebuilt from it.

Because it lives in commit messages, the trailer is kept small. A growing pile
of trailer lines is exactly the kind of noise that bothers teams who care about
clean history or squash merges. So it's never more than two lines, in any
mode:

```
Ai-Codekeep-Ledger: ai=82;class=bugfix-of-ai-code;incident=false
Change-Reason: fix null-deref reported in issue #412
```

`Ai-Codekeep-Ledger` is a single list of `key=value` pairs separated by `;`.
Higher modes (see [MODES.md](MODES.md)) add fields to this one line. They never
add lines.

| Field | Meaning | Used from |
|---|---|---|
| `ai` | Percentage of this commit written by AI, from 0 to 100 | `minimal` |
| `class` | One of `feature`, `refactor`, `bugfix`, `bugfix-of-ai-code`, `revert` | `standard` |
| `incident` | `true` only if the commit really fixes a production incident. Otherwise left out or `false`. | `standard` |
| `model` | The model, written as `provider/model`, for example `openai/gpt-5`, `google/gemini-3-pro`, `anthropic/claude-opus-5-5`, or `mistral/devstral-2`. This is the [models.dev](https://models.dev) format that Agent Trace also uses. | `audit` |
| `session` | A reference to the session or prompt, for full traceability | `audit` |

`Change-Reason` is plain text on its own line, not part of the compact trailer.
A reason is meant to be read by people, not parsed, so it stays as an ordinary
sentence.

**Squash merges.** A squash merge pastes every commit message of a branch into
one, so a single commit can carry several trailers. They're combined: the
shares are averaged (the sizes of the squashed commits aren't known), the most
significant class is kept (`bugfix-of-ai-code`, then `bugfix`, `revert`,
`feature`, `refactor`), an incident in any of them counts, and the reasons are
joined. If the average isn't precise enough, attest the squashed commit.

## Attest notes

`attest` records attribution after a commit exists, in a git note under
`refs/notes/ai-codekeep`, without changing the commit message. Use it when the
trailer can't go in the message (someone else commits, or the project allows
no trailers), to give each file its own share, or to correct a commit.

```
ai-codekeep attest HEAD --file src/parser.ts=100 --file src/cli.ts=20 --class feature --reason "new parser"
```

The note is a small JSON object:

```json
{ "files": { "src/parser.ts": 100, "src/cli.ts": 20 }, "class": "feature", "reason": "new parser", "by": "ai-codekeep 0.4.0" }
```

| Field | Meaning |
|---|---|
| `ai` | Share for the whole commit, 0 to 100. Used for files not listed in `files`. |
| `files` | Share per file, 0 to 100, keyed by path at that commit. |
| `class`, `incident`, `reason`, `model` | Same meaning as in the trailer. When set, they replace the trailer's values. |
| `by` | The ai-codekeep version that wrote the note. |

`attest` checks its input before writing: files must be part of the commit,
shares must be 0 to 100, and an existing note is only replaced with `--force`.
The local ledger is updated straight away.

The order of precedence for a file's share, most precise first:

1. git-ai or whogitit line-level notes (recorded mechanically)
2. the attest note's value for that file
3. the attest note's `ai` value
4. the `ai=` trailer
5. inference, if it's on (an explicit trailer or note always turns it off)

**Sharing notes.** git doesn't push or fetch notes by default. `hook install`
sets that up once per clone, so notes travel with the commands you already
use:

- **On `git push`**, a pre-push hook first merges in any notes the remote has
  (so a teammate's notes never make your push fail), then pushes yours. It
  never stops the push itself. If it can't push the notes, it prints a
  warning.
- **On `git fetch` and `git pull`**, an extra fetch setting brings the
  remote's notes into a separate tracking ref,
  `refs/notes/remotes/<remote>/ai-codekeep`. It's separate so incoming notes
  can never overwrite local ones you haven't pushed yet. The ledger reads both,
  and local notes win.

Notes added on either side are always kept. If both sides changed the note on
the same commit, the local one wins. `update` notices when notes have changed
and re-reads only the commits whose notes changed. Without the hooks,
`notes push [remote]` and `notes pull [remote]` do the same by hand.
`hook uninstall` removes the hooks and the fetch setting.

**Rewrites.** The first `attest` adds `refs/notes/ai-codekeep` to the repo's
`notes.rewriteRef` setting, so notes follow their commits through
`commit --amend` and `rebase`. A squash merge done on GitHub doesn't carry
notes, so the squashed commit falls back to its trailers. That's one reason
the trailer stays the default record and notes add precision on top.

## Interop with git-ai / whogitit

For each commit, `scripts/ledger.mjs` checks `refs/notes/ai` and
`refs/notes/whogitit` before falling back to the trailer. It doesn't assume a
fixed format for either tool. `notesFileShare()` in `scripts/ledger.mjs` looks
for a few likely field names (`files`, `attribution`, or `lines`, each with an
`aiShare` or `ai_share` value) and falls back to the trailer if none match. If
you use a fork of either tool with a different notes format, that's the only
function you need to change.

## Inference from other tools' AI disclosures

Inference is off by default. Turn it on with `infer on`. Many tools and models
will never follow this skill: cloud agents that commit on their own, editors
that add a co-author line, or teammates using a different agent entirely. With
inference on, the ledger counts their work based on what they already write
into git, instead of recording it as human.

It only applies to commits with no `ai=` value. An explicit trailer always
wins, and git-ai or whogitit notes win over both. The signals are checked in
this order, and the first match counts:

| Signal | `source` | Assumed share | Why |
|---|---|---|---|
| The commit author is an AI tool | `agent-author` | 100% | The agent wrote and committed the change itself. Cloud agents like Copilot's coding agent, Jules, Devin, and Codex do this. |
| Any `Assisted-by:` line | `assisted-by` | 50% | This is the disclosure line used by the Linux kernel, Fedora, LLVM, and others. It says AI helped, but not how much. |
| `Co-authored-by:` or `Generated-by:` naming an AI tool | `co-authored-by` | 50% | Many agents add this, including Claude Code, Aider, Cursor, and Gemini CLI. People use the same line for human co-authors, so only known AI identities count. |

The 50% is a guess, not a measurement, because these lines say AI was involved
without saying how much. That's why these entries are marked
`confidence: "inferred"`, why `report` says how many commits depend on
inference, and why they export to Agent Trace as `mixed` rather than `ai`.

The known identities are in
[assets/ai-identities.json](../assets/ai-identities.json). Each one is a
case-insensitive regular expression matched against `Name <email>`, and
together they cover more than 20 vendors. They're written to avoid false
matches. Tool names that are also common first names (Claude, Devin, Jules,
Kimi, Junie) only match by noreply email or bot account, and automation bots
that aren't AI (dependabot, renovate) are left out.

Add your own patterns with `infer add <regex>`. They're stored in
`extra_ai_identities`, and `infer list` shows everything that's active. Turning
inference on or off, or changing the patterns, rebuilds the local ledger so the
whole history follows the same rule. The built-in list ships with the skill, so
clones running different skill versions can disagree. If that matters to your
team, pin the version, for example with the lock file `npx skills` creates.

Each ledger `history` entry records its `source`: `notes`, `trailer`,
`agent-author`, `assisted-by`, `co-authored-by`, or `null` when there was no
evidence (counted as human). The ledger never stores which identity matched.

## Export: Agent Trace

[Agent Trace](https://agent-trace.dev) is an open specification for recording
AI code attribution (version 0.1, published as an RFC in January 2026). It's
backed by Cursor, Cognition, git-ai, Vercel, and others. It defines what a
record looks like but not where records are stored, so ai-codekeep keeps its
own storage and exports on request:

```
ledger.mjs export --agent-trace [--range A..B]    # JSON Lines on stdout
```

It writes one record for each commit that added lines. This is how
ai-codekeep's data fills in the Agent Trace fields:

| Agent Trace field | Filled from |
|---|---|
| `version` | `"0.1"` (the schema expects `major.minor`) |
| `id` | A UUID derived from the commit SHA, so exporting again gives the same id |
| `timestamp` | The commit's author date |
| `vcs` | `{ "type": "git", "revision": <full SHA> }` |
| `tool` | `{ "name": "ai-codekeep", "version": <CLI version> }` |
| `files[].conversations[].ranges` | The exact lines the commit added, from `git show --unified=0` |
| `contributor.type` | `ai=100` becomes `ai`, `ai=0` becomes `human`, anything in between becomes `mixed`, and no attribution becomes `unknown`. With inference on, agent-authored commits become `ai` and assisted or co-authored ones become `mixed`. |
| `contributor.model_id` | The trailer's `model=` field, when there is one |
| `metadata["ai-codekeep"]` | `class`, `incident`, `reason`, and `session` from the trailers, plus `inferred_from` and `inferred_via` (the AI tool's identity) for inferred commits |

There are two limits to know about. Attribution is per commit (one `ai=`
share), so every range in a commit gets the same contributor. And commits with
no attribution export as `unknown`: Agent Trace has that category, so the
export uses it instead of assuming `human` the way the local ledger does.
Merge commits and commits that only delete lines have no added ranges, so
they're skipped.
