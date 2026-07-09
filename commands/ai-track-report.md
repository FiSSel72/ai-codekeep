---
description: Report AI code share and risk hotspots for this repo (use --json or a --top N argument if the user asked for it).
---

Run `node bin/ledger.mjs report` with whatever flags the user requested
(`--json` for raw data, `--top N` to change how many files are listed).
Present the risk-sorted hotspot list, not just the aggregate AI-share
percentage — the aggregate number is the least useful part of the output.
Call out any file appearing under "unreviewed AI debt" explicitly, since
those are AI-authored files no human has touched since introduction.
