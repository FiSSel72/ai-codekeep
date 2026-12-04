# AGENTS.md

Instructions for AI coding agents working on the ai-codekeep repository
itself. To use ai-codekeep in another project, install the skill as described
in README.md.

## Project overview

ai-codekeep is an [Agent Skill](https://agentskills.io) with a small Node CLI
that has no dependencies. It records how much of each commit was written by AI
in a short git commit trailer. From those trailers it builds a local ledger
that links AI-written files to the fixes, reverts, and incidents that came
later.

## Layout

- `skills/ai-codekeep/` is the product. Installers copy only this folder, so
  everything it needs must live inside it:
  - `SKILL.md`: instructions for agents (Agent Skills format).
  - `scripts/ledger.mjs`: the entire CLI.
  - `references/`: the modes, metrics, and data model docs. These describe
    the intended behavior.
  - `assets/ai-identities.json`: the AI tool identities used by `infer`.
  - `agents/openai.yaml`: optional metadata for Codex's skill picker.
- `bin/ai-codekeep`: a small wrapper that exposes the CLI to npm and Claude
  Code plugins.
- `.claude-plugin/`: the Claude Code plugin and marketplace files.
- `docs/AGENT-SUPPORT.md`: which agents are supported and how.
- `action.yml`: the GitHub Action that posts a summary on pull requests.
  `.github/workflows/pr-summary.yml` runs it on this repo's own pull requests.
- `tests/cli.test.mjs`: end-to-end tests (`npm test`). CI runs them on Linux,
  macOS, and Windows.
- `CHANGELOG.md`: release notes. Add an entry for every change users will
  notice.

## Commands

There's no build step and nothing to install.

- Run the CLI from inside any git repo:
  `node skills/ai-codekeep/scripts/ledger.mjs <command>`. Run it with no
  arguments to see the usage.
- Run the tests with `npm test`. Each test creates a throwaway git repo in the
  temp folder. Add a test for every bug fix and feature, and never use this
  repository as a test fixture.
- This repo tracks itself with ai-codekeep (see `.ai-codekeep/config.json`),
  so the CLI and its git hook do run here. Follow the skill when committing.
- Check the Claude Code plugin files with `claude plugin validate .`

## Conventions

- Files inside `skills/ai-codekeep/` must never link to anything outside that
  folder with a relative path. Link to repo files like SECURITY.md or
  README.md with full GitHub URLs instead.
- Keep `SKILL.md` under 500 lines. Move details into `references/`.
- Keep the `SKILL.md` frontmatter valid for the Agent Skills spec: `name` must
  match the folder name, and `description` must be at most 1024 characters.
- Use Node 18+, ES modules, and built-in modules only. Never add a runtime
  dependency.
- If you change what a mode does, update `references/MODES.md`.
- If you change the ledger or trailer format, update
  `references/DATA-MODEL.md` and bump the version in `package.json`,
  `.claude-plugin/plugin.json`, the `SKILL.md` metadata, and `VERSION` in
  `scripts/ledger.mjs`. A test checks that these match. If the ledger cache
  layout changes, also bump `CACHE_SCHEMA` so existing caches rebuild
  themselves.
- Every value in the ledger must depend only on which commits exist, never
  on the order they were processed in. A test checks that an incremental
  update gives the same result as `--rebuild`.
- Keep examples and wording vendor-neutral. ai-codekeep is for every model
  and agent.
- New entries in `assets/ai-identities.json` need proof of how the tool
  actually signs its commits, and must not match common first names.
- Keep `docs/AGENT-SUPPORT.md` accurate. Only list an agent as tested once
  someone has actually tested it.

## Commits

Use a conventional prefix and a subject line only (`feat:`, `fix:`, `docs:`,
`chore:`), with no body. Don't commit or push unless the maintainer asks.

## Security

The tool makes no network calls and collects no telemetry. Keep it that way.
Never add totals per person to the attribution data (see SECURITY.md).
