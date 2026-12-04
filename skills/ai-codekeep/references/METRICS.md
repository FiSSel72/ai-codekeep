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
  - `"self-attested"`: from an explicit `ai=` commit trailer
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
- **`risk_score`**: see below.

## Risk score

This is a starting formula, meant to be tuned for each project.

```
churn_norm    = min(1, total_lines_seen / 200)
fix_rate_norm = min(1, fix_count / 5)
risk_score    = ai_share * churn_norm * fix_rate_norm
```

A file only counts as a hotspot when it is both mostly AI-written and clearly
costing rework. A file that's 100% AI-written but has never needed a fix
scores low. A file that's 10% AI-written but changes all the time also scores
low, because AI isn't what's driving the cost there. Only files that are both
get flagged. The constants (200 lines, 5 fixes) are rough starting values that
haven't been checked against real data yet. Adjust them once you have a few
months of history.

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
- **Hotspot count**: files with `risk_score` of 0.3 or more
  (`HOTSPOT_THRESHOLD` in `scripts/ledger.mjs`).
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
- **New hotspots**: files whose risk crossed the threshold because of this
  range. **Worsened hotspots**: files that were already over it and got
  riskier.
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
