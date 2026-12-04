# ai-codekeep

Attribution without a feedback loop is just trivia. Plenty of tools will
tell you "62% of this repo is AI-written." ai-codekeep exists to tell you
*which* 62% is actually costing you rework — and to let your coding agent,
whichever model or vendor it comes from, manage that tracking itself at a
verbosity level you choose.

## Why ai-codekeep

Most attribution tracking stops at "who wrote this line." ai-codekeep goes
a step further and asks whether that line held up:

- **Outcome-aware, not just attribution-aware** — links AI authorship to
  the fixes, reverts, and incidents it caused downstream, and reports a
  risk-sorted hotspot list (`ai_share × churn × fix_rate`), not a raw
  percentage.
- **Zero install** — a skill plus a plain Node CLI. No git extension,
  background daemon, or binary to set up.
- **Quiet by default** — commit trailers stay capped at two lines, and
  inline code comments are opt-in only, at `verbose`+ — nothing scattered
  through your source by default.
- **Reasons, not just numbers** — every commit either captures a change
  reason or explicitly asks for one, depending on mode.

If you already run git-ai or whogitit, ai-codekeep layers on top of them —
see [DATA-MODEL.md](skills/ai-codekeep/references/DATA-MODEL.md#interop-with-git-ai--whogitit).
If you don't, it works standalone via commit trailers.

## Install

ai-codekeep is a standard [Agent Skill](https://agentskills.io), so it works
with Claude Code, Codex, GitHub Copilot, Cursor, Gemini CLI, and the other
agents that support the format.

**Any agent** — via the cross-agent [`skills`](https://github.com/vercel-labs/skills) installer:

```bash
npx skills add FiSSel72/ai-codekeep            # current project; -g for global, -a <agent> to pick one
```

**Claude Code** — as a plugin (also puts an `ai-codekeep` command on PATH):

```
/plugin install ai-codekeep --marketplace FiSSel72/ai-codekeep
```

Per-agent details and what's been verified where: [docs/AGENT-SUPPORT.md](docs/AGENT-SUPPORT.md).

## Quick start

Tracking is opt-in per repository. In the repo you want tracked, ask your
agent to *"enable ai-codekeep"*, or run the CLI that ships inside the skill
yourself:

```bash
node .agents/skills/ai-codekeep/scripts/ledger.mjs mode standard   # path depends on where your agent installs skills
node .agents/skills/ai-codekeep/scripts/ledger.mjs hook install    # keep the ledger current, whoever commits
```

Commit `.ai-codekeep/config.json` so your team shares the setting. A repo
without it is treated as `off` — nothing happens until you turn it on.

## Modes

`off → minimal → standard → verbose → audit` — each level only adds detail,
never changes the meaning of a field. Full table in
[MODES.md](skills/ai-codekeep/references/MODES.md).

## Metrics

Per-file AI share, confidence, fix count, revert count, and a risk score
(`ai_share × churn × fix_rate`) meant to surface files that are *both*
AI-heavy and demonstrably expensive — not just AI-heavy. Full definitions in
[METRICS.md](skills/ai-codekeep/references/METRICS.md).

## What this is not

ai-codekeep is a file-level code-quality signal, not an individual
productivity or performance-evaluation system. The tool never aggregates by
person — `history[].author` is always `"ai"` or `"human"`, never a real
name — and none of its metrics were validated as a measure of any one
engineer's output.

One honest caveat: that's a policy choice, not a technical guarantee.
Trailers live in commits and commits carry author names, so anyone with
`git log` could derive per-person numbers themselves — no tool can prevent
that. What we can do is refuse to make it easy: per the
[SPACE framework](https://queue.acm.org/detail.cfm?id=3454124)'s warning
against Activity-style metrics doubling as performance signals, ai-codekeep
will never ship a per-engineer view, and if your team needs that boundary
enforced, it needs a team agreement — not a tool feature.

## CLI

The whole CLI is `skills/ai-codekeep/scripts/ledger.mjs` (also available as
`ai-codekeep` via the Claude Code plugin or npm). Run it from inside a git repo:

```
ai-codekeep status
ai-codekeep mode <off|minimal|standard|verbose|audit>
ai-codekeep ask-for-message <on|off>
ai-codekeep infer [on|off|list|add <regex>|remove <regex>]
ai-codekeep update [--range A..B | --commit SHA | --rebuild]
ai-codekeep report [--json] [--top N] [--range A..B]
ai-codekeep hook <install|uninstall|status>
ai-codekeep export --agent-trace [--range A..B]
```

`ask-for-message` (default off) makes the agent ask you for the commit
subject/body and use it verbatim instead of drafting one itself — the
trailer still gets appended either way.

## Any model, any vendor

ai-codekeep doesn't depend on any one model or agent. It picks up AI
involvement at three levels, from most to least precise:

1. **Agents that follow the skill** — any model in any agent that supports
   Agent Skills writes an explicit `ai=` share and a change reason with
   every commit.
2. **Tools that only disclose** — with `infer on` (off by default), commits
   without that trailer still count as AI-assisted when another tool has
   declared it: an AI agent as the commit author (cloud agents like Copilot's
   coding agent, Jules, Devin, and Codex commit under their own identity),
   an `Assisted-by:` trailer, or an AI identity in `Co-authored-by:`. The
   identity list covers 20+ vendors and is extendable with `infer add`.
   Shares for these are documented assumptions, and reports say how many
   commits rest on them.
3. **Everything else** — the post-commit hook ingests every commit whoever
   makes it. Inline autocomplete that leaves no trace in git can't be
   attributed by any tool, this one included.

## Standards and interop

- **[Agent Skills](https://agentskills.io)** — the skill folder follows the
  open spec (frontmatter, `scripts/`, `references/`), so one install works
  across agents.
- **[Agent Trace](https://agent-trace.dev)** — `export --agent-trace` emits
  attribution as Agent Trace records, the open format backed by Cursor,
  Cognition, git-ai, and others. Mapping in [DATA-MODEL.md](skills/ai-codekeep/references/DATA-MODEL.md#export-agent-trace).
- **git-ai / whogitit notes** — read automatically when present.
- **Other tools' AI disclosures** — ai-codekeep never removes the
  `Co-authored-by:` or `Assisted-by:` lines your agent or project policy adds.
  With `infer on` it can also *count* them (see "Any model, any vendor"
  above).

## Development

`npm test` runs the end-to-end suite (Node's built-in test runner, no
dependencies); CI runs it on Linux, macOS, and Windows. See
[CONTRIBUTING.md](CONTRIBUTING.md) and, for AI agents working on this repo,
[AGENTS.md](AGENTS.md). Release notes are in [CHANGELOG.md](CHANGELOG.md).

## Status

Early — the risk-score constants in particular are a documented starting
heuristic (see [METRICS.md](skills/ai-codekeep/references/METRICS.md#risk-score-starting-heuristic--tune-per-project)),
not something validated against real project data yet. Issues and PRs with
real-world tuning data are the most useful contribution right now.

## License

MIT
