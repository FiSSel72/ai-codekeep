---
name: ai-codekeep
description: Tracks the share of AI- vs human-written code per file and links it to downstream fixes, reverts, and incidents, so AI-heavy hotspots surface as a code-quality signal. Records attribution as one compact git commit trailer and derives a local ledger from history. Use when committing or merging in a repo that has adopted ai-codekeep, when asked about AI code share, AI-authored hotspots, or AI attribution, when exporting Agent Trace records, or when asked to enable, configure, or check ai-codekeep tracking.
license: MIT
compatibility: Requires git and Node.js 18+. Works with any agent that supports Agent Skills.
metadata:
  author: FiSSel72
  version: "0.5.0"
  repository: https://github.com/FiSSel72/ai-codekeep
---

# ai-codekeep

Keep track of who actually wrote the code, an agent or a person, and whether
that code held up. Knowing that a file is 82% AI-written isn't very useful on
its own. Knowing that it's 82% AI-written and has needed more fixes than any
other file this month is.

## The CLI

Everything mechanical is done by one script that ships with this skill:
`scripts/ledger.mjs`, relative to this skill's folder. Run it with Node from
the root of the repository:

```
node <this-skill's-folder>/scripts/ledger.mjs <command>
```

If an `ai-codekeep` command is already on the PATH (the npm package and the
Claude Code plugin provide one), `ai-codekeep <command>` does the same thing.
The commands are `status`, `mode`, `ask-for-message`, `infer`, `attest`,
`notes`, `update`, `report`, `calibrate`, `hook`, and `export`. Run it with no arguments to see how to use
them.

## Principles

1. **Commits are the record, and the ledger is built from them.** Each commit
   gets one compact `Ai-Codekeep-Ledger:` trailer and one `Change-Reason:`
   line, nothing more. Those trailers are what lasts: they move with the
   commit through merges, pushes, and clones. `.ai-codekeep/ledger.json` is a
   local summary built from them. Answer questions from the ledger, but never
   commit it. It's a cache that git ignores, and only `config.json` is
   shared. Don't add "written by AI" comments to source files unless the mode
   is `verbose` or `audit` (see [references/MODES.md](references/MODES.md)).
   Those comments go stale and clutter diffs.
2. **Only report what you did, never guess.** Never try to judge from its
   style whether existing code was written by AI. Only record attribution for
   changes you make yourself in this session. The one exception is opt-in and
   based on what tools declare, never on the code: with `infer on`, the CLI
   counts commits that other tools marked as AI-assisted (see "When asked
   about it").
3. **Never make up a reason.** A reason comes from a linked issue, PR, or
   failing test, from the user's own words, or from asking. Don't invent one
   that just sounds plausible.
4. **Count changes, not total lines.** When you work out the AI share, count
   the hunks or functions you changed in this session, not the file's total
   length. Reformatting or generated boilerplate shouldn't inflate it.

## Before committing

1. Read `.ai-codekeep/config.json`, specifically `mode` and
   `ask_for_commit_message`. If the file doesn't exist, the repo hasn't
   opted in. Treat it as `off` and skip everything below. Never create
   ai-codekeep files in a repo on your own.
2. If the mode is not `off`:
   - If `ask_for_commit_message` is `true`, ask the user for the commit
     message before writing anything, and use it exactly as given. Don't
     rewrite or tidy it. If they answer `wip: updated 1 2 3`, that's the
     message, with the trailers added after it. If it's `false` (the
     default), write the message yourself as usual.
   - Work out this commit's AI share: the lines or hunks you wrote in this
     session divided by the total lines changed.
   - Find the reason and the class:
     - First look for a linked issue, PR number, or failing test name in the
       conversation or the branch name.
     - If the change fixes a file whose ledger entry has
       `last_touched_by: "ai"`, use `class=bugfix-of-ai-code`. This is the
       most important signal the system produces.
     - If you can't find a reason: in `standard` or `verbose`, write
       `Change-Reason: unspecified` and commit anyway, without stopping to
       ask. In `audit`, ask the user for a one-line reason first. Teams on
       `audit` chose that extra step.
   - Add the trailers using the fields for the current mode. The format is in
     [references/DATA-MODEL.md](references/DATA-MODEL.md). In `standard` it
     looks like this:
     ```
     Ai-Codekeep-Ledger: ai=82;class=bugfix-of-ai-code;incident=false
     Change-Reason: fix null-deref reported in issue #412
     ```
     In `audit`, also add `model=` with your own model in `provider/model`
     form, for example `openai/gpt-5`, `google/gemini-3-pro`, or
     `anthropic/claude-opus-5-5`.
     Your own trailer always wins over anything the CLI could infer, so write
     it even if your tool already adds a co-author line.
     Only set `incident=true` when the commit fixes a real production
     incident, never for an ordinary bug. The incident rate is only useful if
     this is used honestly.
3. After committing, run `update --commit HEAD` to add the commit to the local
   ledger. Running it twice does no harm, so it doesn't matter if the repo's
   git hook already did it.

### When the trailer can't go in the message

Sometimes you can't put the trailer in the commit message: the user commits
themselves, the project doesn't allow trailers, or the commit already exists.
Then record attribution after the commit with `attest`. It stores a git note
and leaves the message alone:

```
attest HEAD --ai 82 --class bugfix-of-ai-code --reason "fix null-deref reported in issue #412"
```

Use `--file PATH=N` (repeatable) when files got different shares, for
example `--file src/parser.ts=100 --file src/cli.ts=20`. Attest notes are more
precise than the trailer, so prefer them whenever shares differ by file. If
the user commits themselves, wait until they have, then attest that commit.
`attest <commit> --show` prints an existing note, and `--force` replaces one.

git doesn't share notes on its own, but `hook install` takes care of it:
notes then go out with every `git push` and come in with every `git pull`, so
there's nothing extra to do. Without the hooks, `notes push` and `notes pull`
share them by hand. Don't push yourself unless the user asks.

### Other trailers

Keep all trailers together in one block at the end of the message, so
`git interpret-trailers` and other tools can read them. ai-codekeep only adds
its own lines: never remove or change other trailers. Keep any
`Co-authored-by:` or `Assisted-by:` line that your agent or the project's AI
policy requires. ai-codekeep doesn't replace a project's own disclosure rules.
Never add a `Signed-off-by:` for the user. Signing off is theirs to do.

## On merge

If the mode is `standard` or higher and you're doing the merge yourself, run
`update`, then `report --range <base>..<head>`, and put its summary in the
merge commit message: the AI share of the branch's changes, any new or worse
hotspots, and fixes to AI-written code. In `standard` and `verbose` this is
for information only, so mention any new hotspot but don't stop the merge. In
`audit`, a new hotspot is a reason to stop and check with the user before
merging.

## When asked about it

- **Status:** run `status` and sum up the mode, `ask-for-message`, inference,
  and the number of tracked files in a sentence or two. If the repo isn't
  enabled, say so and offer to enable it.
- **Turning it on or changing the mode:** run
  `mode <off|minimal|standard|verbose|audit>` instead of editing the JSON.
  Explain what changes at the new level using
  [references/MODES.md](references/MODES.md). When enabling for the first
  time, offer `hook install`. Its git hooks keep the ledger current whichever
  agent or person commits, and share attest notes through normal pushes and
  pulls. Each clone needs it once, so offer it to anyone who clones the repo.
- **Leaving files out of the ranking:** `ignore add <glob>` keeps files such
  as generated code or docs out of hotspots (`ignore list` shows the current
  patterns; lockfiles and LICENSE are left out by default).
- **Commit messages:** `ask-for-message <on|off>` switches between asking the
  user for commit messages and writing them yourself. With no argument it
  shows the current setting.
- **Counting other tools' AI commits:** `infer <on|off>` is off by default.
  When it's on, a commit without an `ai=` trailer still counts as AI-assisted
  if an AI agent is its author, or if it has `Assisted-by:` or an AI tool in
  `Co-authored-by:`. This covers tools and models that don't use this skill.
  Tell the user that the shares for these are estimates (100% when an agent
  is the author, 50% when it assisted) and that `report` shows how many
  commits rely on them. `infer list` shows the built-in vendor identities,
  and `infer add <regex>` covers an in-house bot or a tool that isn't on the
  list.
- **Report:** run `report`. Use `--json` for raw data, `--top N` to limit the
  list, or `--range A..B` to see what one branch or range changed. Lead with
  the list of risky files and any unreviewed AI debt. The overall percentage
  is the least useful number in it. The metrics are explained in
  [references/METRICS.md](references/METRICS.md).
- **Is the risk score any good?** Run `calibrate`. It replays the repo's
  history and reports how often flagged hotspots really needed a fix
  afterwards, compared with files in general. Report the lift and say plainly
  when there's too little history for the numbers to mean much.
- **Export:** `export --agent-trace [--range A..B]` writes
  [Agent Trace](https://agent-trace.dev) records as JSON Lines, for tools
  that read that open attribution format.

## Interop

The ledger already reads line-level attribution notes from git-ai
(`refs/notes/ai`) and whogitit (`refs/notes/whogitit`) when they exist, and
trusts them over trailer estimates. Don't overwrite that data with a less
reliable guess. Details are in
[references/DATA-MODEL.md](references/DATA-MODEL.md).
