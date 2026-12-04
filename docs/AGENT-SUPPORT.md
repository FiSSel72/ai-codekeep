# Agent support

ai-codekeep ships as a standard [Agent Skill](https://agentskills.io): one
self-contained folder (`skills/ai-codekeep/`) holding the instructions,
the CLI, and its reference docs. Any agent that implements the Agent Skills
format can load it, with any underlying model; nothing in it is specific
to one vendor.

## Installing per agent

| Agent | How | Status |
|---|---|---|
| Claude Code | Plugin: `/plugin install ai-codekeep --marketplace FiSSel72/ai-codekeep` (or `npx skills add FiSSel72/ai-codekeep -a claude-code`) | Manifests validated with `claude plugin validate`; not yet field-tested end to end |
| OpenAI Codex | `npx skills add FiSSel72/ai-codekeep -a codex` (installs to `.agents/skills/`) | Spec-compliant, not yet field-tested; includes `agents/openai.yaml` for Codex's skill UI |
| GitHub Copilot, Cursor, Gemini CLI, OpenCode, Amp, Cline, Windsurf, Goose, Roo Code, and the other agents `npx skills` supports | `npx skills add FiSSel72/ai-codekeep -a <agent>` | Spec-compliant, not yet field-tested |
| No agent (plain git) | Run the CLI directly and `hook install` | Mechanical features only (see below) |

"Spec-compliant, not yet field-tested" means the skill follows the Agent
Skills format these agents implement, but nobody has yet confirmed the full
commit workflow end to end in that agent. If you have, open a PR moving it
up — this table should only claim what's been verified.

Once installed, the skill is picked up automatically when a request
matches it ("show the ai-codekeep report", "enable ai-codekeep"). To invoke
it explicitly: `/ai-codekeep` in Claude Code, `$ai-codekeep` in Codex, or
your agent's own skill-mention syntax.

## What depends on the agent, and what doesn't

| Feature | Needs an agent following SKILL.md? |
|---|---|
| Writing the `Ai-Codekeep-Ledger` trailer with an honest `ai=` share | Yes — only the author knows what it wrote |
| Counting commits from tools that don't follow the skill (`infer on`) | No — read from the commit author and `Assisted-by:` / `Co-authored-by:` trailers |
| Change-reason capture, `ask-for-message`, merge summaries, `audit` gating | Yes |
| Ingesting commits into the ledger | No — the `hook install` post-commit hook does it for every commit, whoever makes it |
| `report`, `export --agent-trace`, `status` | No — plain CLI |

The post-commit hook is the vendor-neutral backbone: install it once per
repo and the ledger stays current no matter which agents, IDEs, or people
are committing. Agents only add what a hook can't know — how much of the
change they wrote, and why it was made.

## Tools that will never follow the skill

Plenty of AI involvement comes from tools that don't load skills at all, or
from teammates on a different agent. With `infer on`, the ledger counts
their commits from what those tools already declare:

| What the tool does | Examples | Picked up as |
|---|---|---|
| Commits under its own agent identity | Copilot coding agent, Jules, Devin, Codex cloud, Cursor background agents, Factory Droid | `agent-author` (100%) |
| Adds an AI `Co-authored-by:` trailer | Claude Code, Aider, Cursor, Gemini CLI, Amp, OpenCode | `co-authored-by` (50%) |
| Follows a project policy requiring `Assisted-by:` | Linux kernel, Fedora, LLVM contributors, any agent | `assisted-by` (50%) |
| Inline autocomplete only, nothing in git | Tab completion in most editors | Not attributable by any tool |

The identity list lives in `skills/ai-codekeep/assets/ai-identities.json`
and covers 20+ vendors; `infer add <regex>` handles anything missing. Exact
author names and emails vary by tool version — if one of your tools isn't
being picked up, check its commits with `git log --format='%an <%ae>%n%b'`
and add a pattern (or open a PR adding it to the list).

## Instructions files

ai-codekeep doesn't need an `AGENTS.md`, `CLAUDE.md`, or `.cursor/rules` entry
in your project — skills are discovered by their description. If your team
wants every agent to follow ai-codekeep on every commit regardless of skill
triggering, one line in your project's `AGENTS.md` (read by Codex, Cursor,
Copilot, Gemini CLI, and by Claude Code when no `CLAUDE.md` exists) does it:

```
When committing, follow the ai-codekeep skill if .ai-codekeep/config.json exists.
```
