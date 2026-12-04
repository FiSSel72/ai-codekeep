# ai-codekeep

Plenty of tools can tell you that 62% of your repo was written by AI. That
number alone doesn't help much. ai-codekeep tells you which part of that 62%
keeps needing fixes, so you know where to look. Your coding agent does the
tracking as it works, whatever model or vendor it comes from, at a level of
detail you choose.

## Why ai-codekeep

Most attribution tools stop at "who wrote this line." ai-codekeep also asks
whether that line held up.

- **It follows the outcome.** AI-written files are linked to the fixes,
  reverts, rework, and incidents that came after them. The report ranks files
  by risk instead of handing you one big percentage, and `calibrate` checks
  against your own history whether that ranking actually predicts trouble.
- **Nothing extra to install.** It's a skill plus a small Node script. No git
  extension, no background service, no binary.
- **It stays out of the way.** Each commit gets at most two short trailer
  lines. Comments inside your code are off unless you turn them on with the
  `verbose` or `audit` modes.
- **It records why.** Every commit carries a reason for the change, or the
  agent asks you for one, depending on the mode.

If you already use git-ai or whogitit, ai-codekeep reads their data and builds
on it (see
[DATA-MODEL.md](skills/ai-codekeep/references/DATA-MODEL.md#interop-with-git-ai--whogitit)).
If you don't, it works on its own using commit trailers.

## Install

ai-codekeep is a standard [Agent Skill](https://agentskills.io). It works with
Claude Code, Codex, GitHub Copilot, Cursor, Gemini CLI, and the other agents
that support the format.

For any agent, use the cross-agent
[`skills`](https://github.com/vercel-labs/skills) installer:

```bash
npx skills add FiSSel72/ai-codekeep    # add -g for all projects, -a <agent> for one agent
```

For Claude Code, you can also install it as a plugin. This also gives you an
`ai-codekeep` command:

```
/plugin install ai-codekeep --marketplace FiSSel72/ai-codekeep
```

[docs/AGENT-SUPPORT.md](docs/AGENT-SUPPORT.md) lists each agent and what has
been tested where.

## Quick start

Tracking is off until you turn it on for a repository. In the repo you want
to track, ask your agent to "enable ai-codekeep", or run the script that comes
with the skill:

```bash
node .agents/skills/ai-codekeep/scripts/ledger.mjs mode standard
node .agents/skills/ai-codekeep/scripts/ledger.mjs hook install
```

The path depends on where your agent installs skills. The second command adds
git hooks that keep the ledger up to date no matter who commits, and that
share attestations whenever you push or pull. Each clone runs it once.

Then commit `.ai-codekeep/config.json` so your team shares the same settings.
A repo without that file is treated as `off`.

## Modes

There are five modes: `off`, `minimal`, `standard`, `verbose`, and `audit`.
Each step up adds detail and never changes what an existing field means. The
full table is in [MODES.md](skills/ai-codekeep/references/MODES.md).

## Metrics

For each file you get the AI share, how confident that number is, how many
fixes and reverts it needed, and a risk score. The risk score combines how
much of the file AI wrote with how often it needed fixes lately and how much
of the AI-written code was changed again within 30 days. Old trouble fades
over time. A file that's mostly AI-written but stable scores zero. Hotspots
are the riskiest 10% of files rather than anything over a fixed number. Full
definitions are in [METRICS.md](skills/ai-codekeep/references/METRICS.md).

## What this is not

ai-codekeep measures code quality at the file level. It is not a tool for
judging individual people. It never groups numbers by person (`author` in the
ledger is only ever `"ai"` or `"human"`), and none of its metrics were built
to measure any one engineer's work.

To be clear about the limits: this is a choice the tool makes, not something
it can enforce. The trailers live in git commits, and commits carry author
names, so anyone with `git log` could work out per-person numbers on their
own. What ai-codekeep can do is refuse to make that easy. It will never ship a
per-person view, in line with the
[SPACE framework](https://queue.acm.org/detail.cfm?id=3454124)'s warning
against using activity metrics to rate people. If your team wants that line
held, agree on it as a team.

## CLI

The whole CLI is one file, `skills/ai-codekeep/scripts/ledger.mjs`. The Claude
Code plugin also puts it on your PATH as `ai-codekeep`. Without the plugin,
`npx github:FiSSel72/ai-codekeep <command>` runs it straight from GitHub, with
nothing to install. Run it from inside a git repository:

```
ai-codekeep status
ai-codekeep mode <off|minimal|standard|verbose|audit>
ai-codekeep ask-for-message <on|off>
ai-codekeep infer [on|off|list|add <regex>|remove <regex>]
ai-codekeep attest <commit> [--ai N] [--file PATH=N ...] [--class C] [--reason TEXT]
ai-codekeep notes <push|pull> [remote]
ai-codekeep update [--range A..B | --commit SHA | --rebuild]
ai-codekeep report [--json] [--top N] [--range A..B]
ai-codekeep calibrate [--horizon DAYS] [--step DAYS] [--json]
ai-codekeep ignore [list|add <glob>|remove <glob>|reset]
ai-codekeep hook <install|uninstall|status>
ai-codekeep export --agent-trace [--range A..B]
```

`ask-for-message` is off by default. When it's on, the agent asks you for the
commit message and uses your words exactly, instead of writing one itself.
The trailer is added either way.

`attest` records attribution after a commit already exists, as a git note,
without touching the message. It's useful when you commit yourself and want
to keep your messages clean, or when different files in one commit have
different shares. With `hook install`, notes go out with your normal
`git push` and come in with `git pull`. Without the hooks, `notes push` and
`notes pull` share them by hand.

## Any model, any vendor

ai-codekeep doesn't depend on one model or one agent. It picks up AI
involvement in three ways, from most to least precise:

1. **Agents that follow the skill.** Any model in any agent that supports
   Agent Skills writes an exact AI share and a reason with every commit.
2. **Tools that only announce themselves.** With `infer on` (off by default),
   a commit without that trailer can still count as AI-assisted if another
   tool said so. That covers three cases:
   - an AI agent is the commit author (cloud agents like Copilot's coding
     agent, Jules, Devin, and Codex commit under their own name)
   - the commit has an `Assisted-by:` line
   - an AI tool is listed in `Co-authored-by:`

   The built-in list covers more than 20 vendors, and you can add your own
   with `infer add`. The shares for these commits are estimates, and the
   report tells you how many commits rely on them.
3. **Everything else.** The git hook records every commit, whoever made it.
   Autocomplete that leaves no trace in git can't be attributed by any tool,
   including this one.

## Pull request summaries

This repository is also a GitHub Action. Add it to a workflow and every pull
request gets a comment saying what its commits did: the AI share of the
changes, fixes to AI-written code, and any file that became or got worse as a
hotspot. The comment is updated in place on each push instead of piling up.

```yaml
# .github/workflows/ai-codekeep.yml
name: ai-codekeep
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  summary:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 0 # the ledger is built from the full history
      - uses: actions/setup-node@v5
        with:
          node-version: 22
      - uses: FiSSel72/ai-codekeep@master
```

It does nothing in a repository that hasn't enabled tracking. Set
`comment: "false"` to only write the summary to the job's summary page.
Pull requests from forks get a read-only token, so they get the job summary
but no comment.

## Standards it works with

- **[Agent Skills](https://agentskills.io):** the skill folder follows the
  open spec, so one install works across agents.
- **[Agent Trace](https://agent-trace.dev):** `export --agent-trace` writes
  attribution in this open format, which is backed by Cursor, Cognition,
  git-ai, and others. The field mapping is in
  [DATA-MODEL.md](skills/ai-codekeep/references/DATA-MODEL.md#export-agent-trace).
- **git-ai and whogitit notes:** read automatically when they exist.
- **Other tools' AI trailers:** ai-codekeep never removes the
  `Co-authored-by:` or `Assisted-by:` lines your agent or project adds. With
  `infer on`, it counts them too.

## Development

`npm test` runs the end-to-end tests. They use Node's built-in test runner and
need no dependencies. CI runs them on Linux, macOS, and Windows. See
[CONTRIBUTING.md](CONTRIBUTING.md) to get started. AI agents working on this
repo should read [AGENTS.md](AGENTS.md). Release notes are in
[CHANGELOG.md](CHANGELOG.md).

## Status

This is an early project. The risk score's constants are starting guesses,
not values tuned on real project data yet (see
[METRICS.md](skills/ai-codekeep/references/METRICS.md#risk-score)). Run
`ai-codekeep calibrate` on a repo with some history to see how well the score
predicts fixes there. Issues and PRs with what you find are the most useful
contribution right now.

## License

MIT
