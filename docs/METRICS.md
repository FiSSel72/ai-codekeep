# Metrics

## File-level

- **`ai_share`** — rolling, lines-changed-weighted average of the AI-authored
  percentage across every commit that has touched this file. Weighted by
  diff size *of each commit*, not raw file LOC, so one large AI-authored
  initial commit doesn't get diluted to nothing by a hundred one-line human
  edits, and vice versa.
- **`last_touched_by`** — `"ai"` or `"human"`, whichever authored the most
  recent change.
- **`confidence`** — `"notes"` (seeded from git-ai/whogitit line-level data),
  `"self-attested"` (from this session's own commit trailers), or
  `"unknown"` (no attribution data available for a historical commit — never
  guessed from code style).
- **`fix_count`** — number of commits against this file whose `Change-Class`
  starts with `bugfix`.
- **`revert_count`** — number of commits with `Change-Class: revert`.
- **`risk_score`** — see below.

## Risk score (starting heuristic — tune per project)

```
churn_norm    = min(1, total_lines_seen / 200)
fix_rate_norm = min(1, fix_count / 5)
risk_score    = ai_share * churn_norm * fix_rate_norm
```

The intent: a file is only a "hotspot" if it is *both* AI-heavy *and*
demonstrably costing rework. A file that's 100% AI-written but has never
needed a fix scores low. A file that's 10% AI-written but churns constantly
scores low too — the AI attribution isn't the thing driving the cost. Only
the intersection surfaces. The constants (200 lines, 5 fixes) are arbitrary
normalization points, not calibrated against real data yet — treat them as a
starting point to adjust once you have a few months of history.

## Project-level (from `ai-codekeep report`)

- **Project AI share** — total-lines-weighted average of every tracked
  file's `ai_share`. Reported, but deliberately shown *below* the hotspot
  list in output — it's the least actionable number in the report.
- **Hotspot count** — files with `risk_score >= 0.3` (see
  `HOTSPOT_THRESHOLD` in `bin/ledger.mjs`).
- **Unreviewed AI debt** — files where `last_touched_by == "ai"` and every
  entry in `history` was authored by AI (no human has touched the file since
  it was introduced).

## Change-level

- **`reason`** — free text, inferred from a linked issue/PR/failing test or
  supplied explicitly by the user. Never fabricated.
- **`class`** — one of `feature`, `refactor`, `bugfix`, `bugfix-of-ai-code`,
  `revert`. `bugfix-of-ai-code` is the category the rest of this system
  exists to produce: it's the difference between "AI wrote this" and "AI
  wrote this and it needed a human fix."

## Explicitly not measured

- Raw lines of code as a standalone metric — see
  ["Lines Don't Matter"](https://barazany.dev/blog/how-we-measured-65-percent-ai-written-code-and-why-lines-dont-matter)
  for why this is a weak proxy on its own; it's only used here as a
  *weighting* factor, never reported by itself.
- Style-based AI detection on code with no attribution history. If
  `confidence` is `unknown`, it stays `unknown`.
