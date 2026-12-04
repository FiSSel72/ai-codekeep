# Metrics

## Per file

- **`ai_share`**: the average AI share across every commit that touched the
  file, weighted by how many lines each commit changed. A commit with no
  attribution counts as 0%. Weighting by each commit's diff, rather than by
  the file's total size, means one big AI-written first commit isn't drowned
  out by a hundred one-line human edits, and the other way round.
- **`last_touched_by`**: `"ai"` or `"human"`, whoever wrote the newest commit
  (by commit date) that touched the file. A commit counts as AI when its
  share is 50% or more, so with inference on, assisted and co-authored
  commits count as AI.
- **`days_since_ai_touch`**: worked out when you run `report`, not stored. For
  files where AI wrote the newest commit, it's the number of days since that
  commit. Once a person touches the file, it becomes `null`. It tells you how
  long AI-written code has gone without anyone looking at it, which says more
  than a yes-or-no "unreviewed" flag.
- **`confidence`**: how the share was determined. It's one of:
  - `"notes"`: from git-ai or whogitit line-level data
  - `"self-attested"`: from an explicit `ai=` commit trailer or an attest
    note
  - `"inferred"`: from another tool's AI disclosure, such as an AI commit
    author, `Assisted-by:`, or an AI `Co-authored-by:`. The share is an
    estimate, and this only happens with inference on. See DATA-MODEL.md.
  - `"unknown"`: no attribution data for an older commit. It's never guessed
    from how the code looks.
- **`fix_count`**: how many commits to this file have a `class` that starts
  with `bugfix`.
- **`revert_count`**: how many commits have `class=revert`.
- **`incident_count`**: how many commits are marked `incident=true`. This is
  opt-in and separate from `fix_count`, which counts every bugfix whether or
  not it was tied to a real incident.
- **`risk_score`**, **`fix_pressure`**, **`rework`**: shown by `report` and
  calculated when it runs. See below.

## Risk score

The risk score asks one question: is AI-written code in this file costing
extra work right now? It's calculated when you run `report`, not stored,
because the answer changes with time.

```
risk = ai_share * (fix_pressure + rework) / 2
```

- **`fix_pressure`**: what share of the file's recent changes were fixes. A
  `bugfix` counts 1, `bugfix-of-ai-code` and `revert` count 1.5, and an
  incident adds 1 more. Older events count less: their weight halves every
  90 days.
- **`rework`**: how much of what AI wrote was changed again within 30 days.
  This is the most direct sign that AI code didn't hold up. It fades with age
  the same way.

Both are smoothed with one extra, settled change, so a file with no recent
activity drains towards zero instead of keeping old trouble forever. A file
that's mostly AI-written but stable scores zero. A file that's human-written
scores zero no matter how often it's fixed, because AI isn't what's driving
the cost there.

**Hotspots are relative.** Instead of a fixed cutoff, a hotspot is one of the
riskiest 10% of files that have at least 3 commits, as long as it scores at
least 0.1. Files with fewer commits aren't ranked, because there isn't enough
to judge.

All of these numbers (90 days, 30 days, the weights, 10%, 3 commits, 0.1) are
starting guesses. They live in `RISK` and `FIX_WEIGHT` at the top of the risk
section in `scripts/ledger.mjs`. Don't tune them by feel. Use `calibrate`.

## Calibrate: does the score predict anything?

```
ai-codekeep calibrate [--horizon 90] [--step 30] [--json]
```

`calibrate` replays your history. Every `--step` days it scores each file as
it stood on that date, flags the hotspots, and then checks which files really
needed a fix (a `bugfix`, `revert`, or incident) within the next `--horizon`
days. It reports:

- how often flagged hotspots later needed a fix
- how often any ranked file did (the baseline)
- the lift, which is the first divided by the second

A lift well above 1 means the score is pointing at real trouble. A lift near 1
means it's no better than picking files at random. `calibrate` also runs the
old formula from version 0.3 on the same history, so you can see whether a
change to the model actually helped. It needs history with fixes marked in it
(the `class` field), and with little history it says the numbers are noisy.

### How it relates to DORA's Change Failure Rate

`risk_score` only looks at git, so it's an early warning sign and not a
replacement for DORA's Change Failure Rate or time to restore. It can't see
deployments or production incidents, only fix and revert commits, and a
commit marked `bugfix` doesn't prove something broke in production. Present
it as "worth a look," never as a reliability number. For something closer to
a real Change Failure Rate split by who wrote the code, use the incident rate
below. It only counts commits someone explicitly marked as tied to an
incident.

## Whole project (from `ai-codekeep report`)

- **Project AI share**: the AI share across all tracked files, weighted by
  lines. It's printed last, after the list of risky files, because it's the
  least useful number in the report.
- **Hotspots**: the riskiest 10% of files with 3 or more commits, as long as
  they score at least 0.1 (see above). Deleted files, and files matching the
  ignore patterns, are left out of this and everything below except the
  incident rate.

**Ignore patterns.** Lockfiles, LICENSE, minified and source map files, and
test snapshots aren't code anyone reviews, so by default they don't compete
for hotspot slots. `ignore list` shows the patterns, `ignore add <glob>` and
`ignore remove <glob>` change them (for example `ignore add "docs/**"`), and
`ignore reset` goes back to the defaults. Patterns work like `.gitignore`: `*`
stays inside a folder, `**` crosses folders, and a pattern without a slash
matches a file name anywhere. The list lives in the committed config, so the
team shares it. Ignored files stay in the ledger, and the report says how
many it left out.
- **Unreviewed AI debt**: files where every commit so far was written by AI,
  meaning no person has touched them since they were added. The report also
  shows the oldest `days_since_ai_touch` among them, so "2 files" becomes "2
  files, oldest untouched for 30 days." How long code waits for a person is
  the useful part.
- **Incident rate by attribution**: what share of AI-written commits were
  marked `incident=true`, next to the same number for human-written commits.
  It only appears once at least one commit has been marked as an incident, so
  you never see a misleading 0% next to 0% when nobody uses the field yet.
- **Inferred commits**: with inference on, how many commits were counted from
  another tool's AI disclosure instead of an explicit `ai=` value. It's shown
  whenever it isn't zero, so estimates are never mistaken for measurements.

## One branch or range (from `report --range A..B`)

This shows what one branch or range of commits did, and it's what agents use
for merge summaries. It's calculated from the same ledger. For each file the
range touched, the "before" value is the same file recalculated without the
range's commits, so the comparison is exact.

- **AI share of changes**: the AI share of just the range's changes, weighted
  by lines.
- **Fixes, and fixes of AI-written code**: commits in the range whose class
  starts with `bugfix`, and those marked `bugfix-of-ai-code`.
- **New hotspots**: files the range touched that are hotspots now but weren't
  without the range's commits. **Worsened hotspots**: files that were already
  hotspots and got riskier.
- **Commits not in the ledger**: commits in the range that haven't been
  added yet. If this isn't zero, run `update` first.

## Per change

- **`reason`**: free text. It comes from a linked issue, PR, or failing test,
  or from the user. It's never made up.
- **`class`**: one of `feature`, `refactor`, `bugfix`, `bugfix-of-ai-code`,
  or `revert`. `bugfix-of-ai-code` is the most important one, because it's
  the difference between "AI wrote this" and "AI wrote this and it needed
  fixing."

## Files, not people

`author` in the ledger is always `"ai"` or `"human"`, never a person's name.
That's on purpose. The
[SPACE framework](https://queue.acm.org/detail.cfm?id=3454124) warns against
using activity metrics to judge individuals, so ai-codekeep should never gain
a per-person view. If you extend ai-codekeep, keep it that way. See also
[SECURITY.md](https://github.com/FiSSel72/ai-codekeep/blob/master/SECURITY.md#security--privacy).

To be precise about where this stops: the rule covers what the tool
calculates, not what git allows. Trailers sit in commits, and commits carry
author names, so anyone determined to can work out per-person numbers with
plain git. The rule means ai-codekeep never produces or encourages that view.
It's a line for contributors, not a technical protection for teams.

## Not measured

- Lines of code on their own. They're a weak signal by themselves (see
  ["Lines Don't Matter"](https://barazany.dev/blog/how-we-measured-65-percent-ai-written-code-and-why-lines-dont-matter)),
  so they're only used for weighting and never reported alone.
- Guessing from code style whether code with no history was written by AI. If
  `confidence` is `unknown`, it stays `unknown`. Inference reads what tools
  say about themselves in commit data, never what the code looks like.
