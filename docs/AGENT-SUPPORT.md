# Agent support

ai-codekeep ships as a standard [Agent Skill](https://agentskills.io). It's one
folder, `skills/ai-codekeep/`, that holds the instructions, the CLI, and the
reference docs. Any agent that supports the Agent Skills format can load it,
with any model behind it. Nothing in it is tied to one vendor.

## Installing per agent

| Agent | How to install | Status |
|---|---|---|
| Claude Code | `/plugin install ai-codekeep --marketplace FiSSel72/ai-codekeep`, or `npx skills add FiSSel72/ai-codekeep -a claude-code` | Plugin manifests pass `claude plugin validate`. Not yet tested end to end. |
| OpenAI Codex | `npx skills add FiSSel72/ai-codekeep -a codex` (installs to `.agents/skills/`) | Follows the spec, not yet tested. Includes `agents/openai.yaml` for Codex's skill picker. |
| GitHub Copilot, Cursor, Gemini CLI, OpenCode, Amp, Cline, Windsurf, Goose, Roo Code, and other agents `npx skills` supports | `npx skills add FiSSel72/ai-codekeep -a <agent>` | Follows the spec, not yet tested. |
| No agent (plain git) | Run the CLI yourself and `hook install` | Only the automatic parts work (see below). |

"Not yet tested" means the skill follows the format these agents support, but
nobody has yet confirmed the full commit workflow in that agent. If you have,
please open a PR and update the table. This page should only claim what has
actually been checked.

Once installed, the skill kicks in on its own when you ask for something it
covers, like "show the ai-codekeep report" or "enable ai-codekeep". To call it
by name, use `/ai-codekeep` in Claude Code, `$ai-codekeep` in Codex, or your
agent's usual way of mentioning a skill.

## What needs an agent and what doesn't

| Feature | Needs an agent following SKILL.md? |
|---|---|
| Writing the `Ai-Codekeep-Ledger` trailer with a real `ai=` share | Yes. Only whoever wrote the change knows how much of it they wrote. |
| Attesting a commit after the fact (`attest`) | Usually. The agent knows its share, but a person can run it too. |
| Counting commits from tools that don't use the skill (`infer on`) | No. It reads the commit author and the `Assisted-by:` and `Co-authored-by:` lines. |
| Asking for a change reason, `ask-for-message`, merge summaries, `audit` checks | Yes. |
| Adding commits to the ledger | No. The git hook from `hook install` does it for every commit. |
| `report`, `calibrate`, `export --agent-trace`, `status` | No. These are plain CLI commands. |

The git hook is what makes this work with any vendor. Install it once per repo
and the ledger stays current whichever agents, editors, or people are
committing. Agents only add what a hook can't know: how much of the change
they wrote, and why it was made.

## Tools that will never follow the skill

A lot of AI work comes from tools that don't load skills at all, or from
teammates using a different agent. With `infer on`, the ledger counts their
commits based on what those tools already write into git:

| What the tool does | Examples | Recorded as |
|---|---|---|
| Commits under its own agent name | Copilot coding agent, Jules, Devin, Codex cloud, Cursor background agents, Factory Droid | `agent-author` (100%) |
| Adds an AI tool to `Co-authored-by:` | Claude Code, Aider, Cursor, Gemini CLI, Amp, OpenCode | `co-authored-by` (50%) |
| Adds `Assisted-by:` because the project asks for it | Linux kernel, Fedora, and LLVM contributors, or any agent | `assisted-by` (50%) |
| Only autocompletes in the editor, nothing in git | Tab completion in most editors | Can't be attributed by any tool |

The list of known AI identities is in
`skills/ai-codekeep/assets/ai-identities.json` and covers more than 20 vendors.
Use `infer add <regex>` for anything missing. Tools sometimes change the name
or email they commit with. If one of yours isn't being picked up, look at what
it actually writes with `git log --format='%an <%ae>%n%b'` and add a pattern,
or open a PR to add it to the list.

## Instruction files

You don't need to mention ai-codekeep in your project's `AGENTS.md`,
`CLAUDE.md`, or `.cursor/rules`. Agents find skills through their description.
If you want every agent to follow ai-codekeep on every commit anyway, add one
line to your project's `AGENTS.md`. Codex, Cursor, Copilot, and Gemini CLI read
that file, and so does Claude Code when there's no `CLAUDE.md`:

```
When committing, follow the ai-codekeep skill if .ai-codekeep/config.json exists.
```
