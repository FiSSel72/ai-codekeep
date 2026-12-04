# AGENTS.md

Instructions for AI coding agents working on the ai-codekeep repository
itself. (To *use* ai-codekeep in another project, install the skill — see
README.md.)

## Project overview

ai-codekeep is an [Agent Skill](https://agentskills.io) plus a zero-dependency
Node CLI. It records AI-vs-human authorship as a compact git commit trailer
and derives a local ledger that links AI-authored files to later fixes,
reverts, and incidents.

## Layout

- `skills/ai-codekeep/` — **the product.** Cross-agent installers copy only
  this folder, so it must be fully self-contained:
  - `SKILL.md` — agent-facing instructions (Agent Skills format).
  - `scripts/ledger.mjs` — the entire CLI.
  - `references/` — modes, metrics, and data-model docs; the source of truth
    for behavior.
  - `assets/ai-identities.json` — AI agent identities used by `infer`.
  - `agents/openai.yaml` — optional Codex UI/invocation metadata.
- `bin/ai-codekeep` — shim exposing the CLI for npm and Claude Code plugins.
- `.claude-plugin/` — Claude Code plugin and marketplace manifests.
- `docs/AGENT-SUPPORT.md` — the per-agent support matrix.
- `tests/cli.test.mjs` — end-to-end tests (`npm test`), run in CI on
  Linux, macOS, and Windows.
- `CHANGELOG.md` — release notes; add an entry for every user-visible change.

## Commands

No build step and no dependencies.

- Run the CLI: `node skills/ai-codekeep/scripts/ledger.mjs <command>` from
  inside any git repo (run with no arguments for usage).
- Run the tests: `npm test` (each test builds a throwaway git repo in the OS
  temp directory). Add a test for every bug fix and feature. Never point
  the CLI at this repository itself.
- Validate the Claude Code plugin manifests: `claude plugin validate .`

## Conventions

- Nothing in `skills/ai-codekeep/` may reference a path outside that folder
  by relative path. Link repo-root files (SECURITY.md, README.md) with
  absolute GitHub URLs.
- Keep `SKILL.md` under 500 lines; move detail into `references/`.
- `SKILL.md` frontmatter must stay valid per the Agent Skills spec: `name`
  matches the folder name, `description` at most 1024 characters.
- Node 18+, ES modules, built-ins only — never add a runtime dependency.
- Changing what a mode does means updating `references/MODES.md`; changing
  the ledger or trailer schema means updating `references/DATA-MODEL.md` and
  bumping the version in `package.json`, `.claude-plugin/plugin.json`, the
  `SKILL.md` metadata, and `VERSION` in `scripts/ledger.mjs` (a test checks
  they agree). Changing the ledger cache layout also means bumping
  `CACHE_SCHEMA`, so existing caches rebuild themselves.
- Every derived ledger field must stay a pure function of the commit set —
  never of ingestion order (a test checks incremental == `--rebuild`).
- Keep examples and wording vendor-neutral: ai-codekeep is for every model
  and agent, not one vendor's.
- Additions to `assets/ai-identities.json` need evidence of how the tool
  actually signs commits, and must not match common human first names.
- Keep `docs/AGENT-SUPPORT.md` factual: list an agent only once it has been
  verified to work.

## Commits

Conventional-prefix subject line only (`feat:`, `fix:`, `docs:`, `chore:`),
no body. Don't commit or push unless the maintainer asks.

## Security

The tool makes no network calls and collects no telemetry; keep it that way.
Never add per-person aggregation of attribution data (see SECURITY.md).
