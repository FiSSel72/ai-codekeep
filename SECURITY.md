# Security & privacy

- **No telemetry, no network calls, no accounts.** Everything ai-codekeep
  does is a local `git` invocation and a local JSON file write. Nothing
  leaves the machine unless you commit `.ai-provenance/` and push it, which
  is your repo's normal git remote doing what it always does.
- **`.ai-provenance/ledger.json` is a plain-text file.** `Change-Reason`
  trailers and ledger `history[].reason` entries are free text supplied by a
  human or inferred from an issue/PR title. Treat them like any other commit
  message: don't put secrets, tokens, or credentials in a change reason. If
  your team has compliance requirements around commit message content,
  those requirements apply here too — this skill introduces no new leakage
  path beyond ordinary git usage, but also no redaction of its own.
- **Reading git-ai / whogitit notes is read-only.** `bin/ledger.mjs` never
  writes to `refs/notes/ai` or `refs/notes/whogitit`; it only reads them if
  present, so it can't corrupt data those tools own.
- **Opt-in by design.** A repo with no `.ai-provenance/config.json` is
  treated as `off` — no files are created, no commit trailers are added,
  until someone explicitly runs `ai-codekeep mode <level>`.

Found a security issue? Open an issue on the repo rather than a PR with the
details, so it can be triaged privately first.
