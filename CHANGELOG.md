# Changelog

All notable changes to ai-codekeep. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project
uses [Semantic Versioning](https://semver.org/) (pre-1.0: minor versions may
break).

## [Unreleased] — 0.3.0

### Added
- `infer` (off by default): count commits that other tools disclosed as
  AI-assisted — an AI agent as the commit author, an `Assisted-by:` trailer,
  or an AI identity in `Co-authored-by:` / `Generated-by:`. Ships an
  identity list covering 20+ vendors (`assets/ai-identities.json`);
  `infer add <regex>` covers anything missing. Inferred entries are labelled
  and `report` states how many commits rest on them.
- Each ledger history entry records its `source` (`notes`, `trailer`,
  `agent-author`, `assisted-by`, `co-authored-by`).
- End-to-end test suite (`npm test`) and CI on Linux, macOS, and Windows.
- `.gitattributes` normalising line endings to LF.

### Changed
- The ledger is now identical regardless of the order commits were
  ingested: every per-file field is recomputed from history ordered by
  committer date. Previously a hook recording a new commit before a
  backfill, or a merge bringing in older commits, could leave
  `last_touched_by` pointing at the wrong commit. Caches from 0.2 rebuild
  automatically.
- Commits with no attribution evidence count as 0% AI in `ai_share`
  consistently (previously this depended on ingestion order).
- `report` prints the project AI share last, after the hotspot list.
- The post-commit hook warns on stderr when Node or the CLI can't be found
  (for example after a plugin update moved it) instead of silently doing
  nothing; `hook status` reports a stale target.

### Fixed
- `report --range A..B` now works. The merge summary SKILL.md has always
  asked agents to write relied on it, but the flag was silently ignored and
  the whole-repo report printed instead. It reports the range's AI share,
  fixes, and new or worsened hotspots.
- `update` no longer creates files in a repo that hasn't enabled tracking,
  and records nothing when the mode is `off` — even if a hook is installed.
- An invalid `ai=` value (not a number from 0 to 100) is ignored with a
  warning instead of corrupting the file's share.
- Renamed files are tracked under their new path instead of a literal
  `old => new` string.
- Paths containing spaces or non-ASCII characters export correctly.

## [0.2.0] — 2026-12-04

### Added
- Standard [Agent Skills](https://agentskills.io) layout: the skill folder
  is self-contained (`scripts/`, `references/`), so cross-agent installers
  work. Install with `npx skills add FiSSel72/ai-codekeep` (Claude Code,
  Codex, Copilot, Cursor, Gemini CLI, and more) or as a Claude Code plugin
  via `.claude-plugin/marketplace.json`.
- `hook install|uninstall|status`: a vendor-neutral post-commit hook.
- `export --agent-trace`: attribution as [Agent Trace](https://agent-trace.dev)
  records.
- `agents/openai.yaml` metadata for Codex.

### Changed
- `AGENTS.md` now holds instructions for agents working on this repo; the
  support matrix moved to `docs/AGENT-SUPPORT.md`.

### Removed
- **Breaking:** the `/ai-track`, `/ai-track-report`, `/ai-track-mode`, and
  `/ai-track-message` slash commands. Ask the agent instead ("show the
  ai-codekeep report"), which works in every agent, or invoke the skill
  directly.
- **Breaking:** `install.sh` / `install.ps1`, replaced by `npx skills add`,
  the Claude Code plugin, and `hook install`.

## [0.1.0] — 2026-07-13

Initial release: the `Ai-Codekeep-Ledger` commit trailer, the derived local
ledger with risk score, verbosity modes, `ask-for-message`, incident rate by
attribution, and git-ai / whogitit notes interop.

[Unreleased]: https://github.com/FiSSel72/ai-codekeep/compare/e63f9a7...HEAD
[0.2.0]: https://github.com/FiSSel72/ai-codekeep/compare/74d3b5d...e63f9a7
[0.1.0]: https://github.com/FiSSel72/ai-codekeep/commits/74d3b5d
