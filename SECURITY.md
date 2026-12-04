# Security & privacy

**No telemetry, no network calls, no accounts.** Everything ai-codekeep does
is a local git command or a local file write. The only things that leave your
machine are what git pushes: your commits, which carry the trailers, and
`.ai-codekeep/config.json`. Attest notes leave when you push: automatically
with every `git push` once you've run `hook install`, otherwise only with
`notes push`. Their reasons are free text, so the advice below applies to
them too. The local caches (`ledger.json` and `state.json`)
are ignored by git automatically and stay on your machine.

**Change reasons are plain text.** The `Change-Reason` trailer and the
`reason` field in the ledger are free text, written by a person or taken from
an issue or PR title. Treat them like any commit message and never put
secrets, tokens, or passwords in them. If your team has rules about what can
go in commit messages, those rules apply here too. ai-codekeep doesn't add any
new way for data to leak beyond normal git use, but it also doesn't redact
anything for you.

**Notes from other tools are only read.** The CLI reads git-ai and whogitit
notes (`refs/notes/ai` and `refs/notes/whogitit`) when they exist. It never
writes to them, so it can't damage data those tools own.

**Nothing happens until you opt in.** A repo without
`.ai-codekeep/config.json` is treated as `off`. No files are created and no
trailers are added until someone runs `ai-codekeep mode <level>`.

**Inference looks at commit identities but doesn't keep them.** With
`infer on`, the CLI checks each commit's author and its `Co-authored-by:` and
`Generated-by:` lines against a list of AI tool identities. The ledger only
records how a commit was counted (for example `agent-author` or
`co-authored-by`), never which identity matched. The one exception is
`export --agent-trace`: it includes the matched AI tool's identity (for
example `Copilot <...@users.noreply.github.com>`) as `inferred_via`, because
that format exists to say which tool contributed. It never includes a
person's identity.

**The git hooks run local code on every commit and push.** `hook install` adds
a post-commit hook and a pre-push hook that run the installed `ledger.mjs` by
its full path, and adds a fetch setting for your remotes. The post-commit hook
only reads git history and writes the local cache. The pre-push hook pushes
attest notes to the same remote you're already pushing to. Still, like any git
hook, they run whatever is at that path, so treat the skill folder like the
rest of your tools. `hook uninstall` removes the hooks and the fetch setting.

**It's not a way to rate people, but that's a policy, not a lock.** The ledger
tracks files, not people. `author` is only ever `"ai"` or `"human"`, and the
tool never totals anything per person. Know where that stops, though: the
trailers sit in ordinary git commits, and commits carry author names, so
plain `git log` can link AI usage to individuals no matter what this tool
does. What ai-codekeep does is refuse to build or encourage that view. It
wasn't designed or tested for judging performance, and using commit data that
way is the misuse the SPACE framework warns about. If that matters in your
organization, make it a team agreement.

Found a security issue? Please open an issue without the details first, so it
can be looked at privately before anything is published.
