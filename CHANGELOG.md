# Changelog

All notable changes to ai-codekeep. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/). Before 1.0, a minor version can
include breaking changes.

## [Unreleased] - 0.5.0

### Added
- Attest notes now travel with your normal `git push` and `git pull`.
  `hook install` adds a pre-push hook that sends them (after merging in any
  notes the remote already has, so a teammate's notes never make your push
  fail), and a fetch setting that brings the remote's notes in on every fetch.
  No more separate `notes push` and `notes pull` steps.
- `update` notices changed notes and re-reads only the commits they belong to.
- A GitHub Action (`uses: FiSSel72/ai-codekeep@master`) that comments on
  each pull request with what its commits did: AI share of the changes, fixes
  to AI-written code, and new or worse hotspots. It updates its own comment
  on each push and does nothing in repos that haven't enabled tracking.
- `ignore [list|add|remove|reset]`: glob patterns for files left out of risk
  ranking. Lockfiles, LICENSE, minified and source map files, and snapshots
  are left out by default.

### Changed
- Much faster on long histories: `update` and `export` read commits in
  batches with one git process instead of one per commit. A 600-commit
  backfill went from 8.6 seconds to 0.4 seconds on Windows.
- The README no longer mentions an npm package, which was never published.
  `npx github:FiSSel72/ai-codekeep <command>` runs the CLI straight from
  GitHub instead.
- Notes fetched from a remote are kept in a separate tracking ref,
  `refs/notes/remotes/<remote>/ai-codekeep`, so they never overwrite local
  notes that haven't been pushed yet.

### Fixed
- Merge commits counted everything the merged branch brought in a second
  time, as unattributed human changes. That lowered AI shares and inflated
  churn after every `git pull` that created a merge and every PR merged with
  a merge commit. Merges now add no history of their own. The cache rebuilds
  itself to apply this.

### CI
- macOS no longer runs Node 18, whose job kept waiting in GitHub's queue until
  it was cancelled. Linux and Windows still test Node 18. Jobs also have a
  10-minute limit, and a newer push cancels the older run.

## [0.4.0] - 2026-12-04

### Added
- `attest`: record attribution after a commit exists, as a git note under
  `refs/notes/ai-codekeep`, without changing the commit message. It can give
  each file its own share (`--file PATH=N`) and set the class, reason,
  incident flag, and model. Notes follow commits through `--amend` and
  rebases. The ledger updates straight away.
- `notes push` and `notes pull` to share attest notes, since git doesn't push
  or fetch notes by default.
- `status` shows how many commits are attested.
- `calibrate`: replays history to check how well the risk score predicts
  fixes, compared with files in general and with the old formula.
- This repository now tracks itself with ai-codekeep.

### Changed
- **New risk score.** It now combines the AI share with fix pressure (the
  share of recent changes that were fixes, weighted by kind) and rework (how
  much AI-written code was changed again within 30 days). Older events fade
  with a 90-day half-life. Hotspots are now the riskiest 10% of files with at
  least 3 commits, instead of anything over a fixed 0.3. The score is
  calculated when a report runs and is no longer stored in the cache.
- Notes are read from one index per notes ref instead of one git call per
  commit, so repos without notes no longer pay for looking them up.
- Rewrote the README and the other docs in plainer language.

### Fixed
- Squash-merged commits with several trailers were read using whichever
  trailer came last for each field, so a mostly AI-written PR could show up as
  0% AI. The trailers are now combined: shares averaged, the most significant
  class kept, any incident counted, and reasons joined.
- Deleted files no longer appear in the report. Their history still counts
  towards the incident rate.
- A renamed file now keeps its whole history. Before, its history was split
  between the old and new paths, and the old path lingered in the report.
  The cache rebuilds itself to apply this.

## [0.3.0] - 2026-12-04

### Added
- `infer` (off by default) counts commits that other tools marked as
  AI-assisted: an AI agent as the commit author, an `Assisted-by:` line, or an
  AI tool in `Co-authored-by:` or `Generated-by:`. It ships with a list of
  more than 20 vendors (`assets/ai-identities.json`), and `infer add <regex>`
  covers anything missing. Inferred entries are labeled, and `report` says
  how many commits rely on them.
- Each ledger history entry now records its `source` (`notes`, `trailer`,
  `agent-author`, `assisted-by`, or `co-authored-by`).
- End-to-end tests (`npm test`) and CI on Linux, macOS, and Windows.
- A `.gitattributes` file that keeps line endings as LF.

### Changed
- The ledger is now the same no matter what order commits were processed in.
  Every value for a file is recalculated from its history, sorted by commit
  date. Before this, a hook recording a new commit before a backfill, or a
  merge bringing in older commits, could leave `last_touched_by` pointing at
  the wrong commit. Caches from 0.2 rebuild automatically.
- Commits with no attribution now always count as 0% AI in `ai_share`.
  Before, this depended on processing order.
- `report` prints the overall AI share last, after the list of risky files.
- The git hook now prints a warning when it can't find Node or the CLI, for
  example after a plugin update moved it, instead of failing silently.
  `hook status` also reports when the hook points to a missing file.

### Fixed
- `report --range A..B` works now. SKILL.md has always told agents to use it
  for merge summaries, but the flag was ignored and the full report printed
  instead. It now shows the range's AI share, fixes, and any files that
  became or got worse as hotspots.
- `update` no longer creates files in a repo that hasn't turned on tracking,
  and records nothing when the mode is `off`, even if a hook is installed.
- An invalid `ai=` value (anything other than a number from 0 to 100) is now
  ignored with a warning instead of breaking that file's numbers.
- Renamed files are tracked under their new path. Before, the path was
  stored as a literal `old => new` string.
- Paths with spaces or non-ASCII characters now export correctly.

## [0.2.0] - 2026-12-04

### Added
- Standard [Agent Skills](https://agentskills.io) layout. The skill folder is
  self-contained (`scripts/` and `references/`), so cross-agent installers
  work. Install with `npx skills add FiSSel72/ai-codekeep` (Claude Code,
  Codex, Copilot, Cursor, Gemini CLI, and more), or as a Claude Code plugin
  through `.claude-plugin/marketplace.json`.
- `hook install|uninstall|status`: a git post-commit hook that works with any
  agent.
- `export --agent-trace`: exports attribution as
  [Agent Trace](https://agent-trace.dev) records.
- `agents/openai.yaml` metadata for Codex.

### Changed
- `AGENTS.md` now holds instructions for agents working on this repo. The
  agent support table moved to `docs/AGENT-SUPPORT.md`.

### Removed
- **Breaking:** the `/ai-track`, `/ai-track-report`, `/ai-track-mode`, and
  `/ai-track-message` slash commands. Ask the agent instead (for example "show
  the ai-codekeep report"), which works in every agent, or call the skill by
  name.
- **Breaking:** `install.sh` and `install.ps1`. Use `npx skills add`, the
  Claude Code plugin, and `hook install` instead.

## [0.1.0] - 2026-07-13

First release: the `Ai-Codekeep-Ledger` commit trailer, the local ledger with
its risk score, the verbosity modes, `ask-for-message`, the incident rate by
attribution, and support for git-ai and whogitit notes.

[Unreleased]: https://github.com/FiSSel72/ai-codekeep/compare/f7d46eb...HEAD
[0.4.0]: https://github.com/FiSSel72/ai-codekeep/compare/fc1f9f0...f7d46eb
[0.3.0]: https://github.com/FiSSel72/ai-codekeep/compare/e63f9a7...fc1f9f0
[0.2.0]: https://github.com/FiSSel72/ai-codekeep/compare/74d3b5d...e63f9a7
[0.1.0]: https://github.com/FiSSel72/ai-codekeep/commits/74d3b5d
