#!/usr/bin/env node
// ai-codekeep ledger engine. No runtime dependencies beyond Node and git.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "0.5.0";
const MODES = ["off", "minimal", "standard", "verbose", "audit"];
// Single compact trailer: the durable record that travels with each commit.
// .ai-codekeep/ledger.json is only a local cache derived from these.
const LEDGER_TRAILER = "Ai-Codekeep-Ledger";
const REASON_TRAILER = "Change-Reason";

function git(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function repoRoot() {
  try {
    return git(["rev-parse", "--show-toplevel"], process.cwd());
  } catch {
    console.error("ai-codekeep: not inside a git repository.");
    process.exit(1);
  }
}

function loadJSON(file, fallback) {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    console.error(`ai-codekeep: could not parse ${file}, refusing to overwrite it.`);
    process.exit(1);
  }
}

function saveJSON(file, obj) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(obj, null, 2) + "\n", "utf8");
}

function paths(root) {
  const dir = path.join(root, ".ai-codekeep");
  return {
    dir,
    ledger: path.join(dir, "ledger.json"),
    config: path.join(dir, "config.json"),
    state: path.join(dir, "state.json"),
  };
}

// ledger.json and state.json are local caches that can always be rebuilt
// from commit history. Committing them would only cause merge conflicts
// between clones that ran `update` at different times.
// config.json (and this .gitignore) stay tracked so the team shares them.
function ensureLocalIgnores(dir) {
  const ignorePath = path.join(dir, ".gitignore");
  if (existsSync(ignorePath)) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    ignorePath,
    "# Local caches, rebuilt from commit history. Never commit these.\nledger.json\nstate.json\n",
    "utf8"
  );
}

// Parses the compact `Ai-Codekeep-Ledger: ai=82;class=bugfix;incident=false`
// trailer into a flat field map, plus the separate free-text Change-Reason
// line. Those two are the only trailers ai-codekeep ever writes. It also
// collects the AI-disclosure trailers other tools write, which are only
// used when inference is enabled.
function parseTrailers(message) {
  const ledgerTrailers = [];
  const reasons = [];
  const assistedBy = [];
  const coAuthors = [];
  for (const line of message.split("\n")) {
    const match = line.match(/^([A-Za-z-]+):\s*(.+)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (match[1] === LEDGER_TRAILER) {
      const fields = {};
      for (const part of value.split(";")) {
        const eq = part.indexOf("=");
        if (eq === -1) continue;
        fields[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
      }
      ledgerTrailers.push(fields);
    } else if (match[1] === REASON_TRAILER) {
      reasons.push(value);
    } else if (key === "assisted-by") {
      assistedBy.push(value);
    } else if (key === "co-authored-by" || key === "generated-by") {
      coAuthors.push(value);
    }
  }
  return {
    fields: combineTrailers(ledgerTrailers),
    reason: [...new Set(reasons)].join("; ") || null,
    assistedBy,
    coAuthors,
  };
}

// A squash merge pastes every commit message into one, so a single commit can
// carry several ledger trailers. They're combined instead of letting the last
// one win: shares are averaged (the sizes of the squashed commits aren't
// known), the most significant class is kept, and an incident in any of them
// counts. An attest note gives exact numbers when that matters.
const CLASS_PRIORITY = ["bugfix-of-ai-code", "bugfix", "revert", "feature", "refactor"];

function combineTrailers(list) {
  if (list.length <= 1) return list[0] || {};
  const combined = {};
  const shares = list
    .map((f) => Number(String(f.ai ?? "").replace(/%$/, "")))
    .filter((n, i) => list[i].ai != null && Number.isFinite(n) && n >= 0 && n <= 100);
  if (shares.length) combined.ai = String(Math.round((shares.reduce((a, b) => a + b, 0) / shares.length) * 10) / 10);
  const classes = list.map((f) => f.class).filter(Boolean);
  const best = CLASS_PRIORITY.find((c) => classes.includes(c));
  if (best) combined.class = best;
  if (list.some((f) => f.incident === "true")) combined.incident = "true";
  for (const key of ["model", "session"]) {
    const found = list.find((f) => f[key]);
    if (found) combined[key] = found[key];
  }
  return combined;
}

// --- Inference from other tools' AI disclosures (opt-in) --------------------
// Off by default. When on, a commit without an ai= attestation can still be
// counted as AI-assisted from declarations other tools already make: an AI
// agent as the commit author, an Assisted-by trailer, or an AI identity in
// Co-authored-by / Generated-by. These are declarations, not guesses from
// code style, but they carry no share, so the shares below are documented
// assumptions and every inferred entry is labelled as such.

const AGENT_AUTHORED_SHARE = 1;
const ASSISTED_SHARE = 0.5;

function identityMatchers(cfg) {
  if (!cfg.infer_ai_identities) return null;
  let base = [];
  try {
    const file = new URL("../assets/ai-identities.json", import.meta.url);
    base = JSON.parse(readFileSync(file, "utf8")).identities.map((i) => i.pattern);
  } catch {
    console.error("ai-codekeep: could not read assets/ai-identities.json, so only custom patterns are used.");
  }
  const matchers = [];
  for (const pattern of [...base, ...(cfg.extra_ai_identities || [])]) {
    try {
      matchers.push(new RegExp(pattern, "i"));
    } catch {
      console.error(`ai-codekeep: ignoring invalid identity pattern ${JSON.stringify(pattern)}.`);
    }
  }
  return matchers;
}

function isAiIdentity(ident, matchers) {
  return matchers.some((re) => re.test(ident));
}

function inferAttribution(info, trailers, matchers) {
  if (!matchers) return null;
  if (isAiIdentity(info.author, matchers)) {
    return { share: AGENT_AUTHORED_SHARE, source: "agent-author", via: info.author };
  }
  if (trailers.assistedBy.length) {
    return { share: ASSISTED_SHARE, source: "assisted-by", via: trailers.assistedBy.join(", ") };
  }
  const aiCoAuthors = trailers.coAuthors.filter((c) => isAiIdentity(c, matchers));
  if (aiCoAuthors.length) {
    return { share: ASSISTED_SHARE, source: "co-authored-by", via: aiCoAuthors.join(", ") };
  }
  return null;
}

const INFERRED_SOURCES = new Set(["agent-author", "assisted-by", "co-authored-by"]);

// ai= must be a number from 0 to 100. Anything else is ignored with a
// warning, because a single NaN would otherwise break a file's share forever.
function parseShare(value, sha) {
  if (value == null) return null;
  const n = Number(String(value).replace(/%$/, ""));
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    console.error(`ai-codekeep: ignoring invalid ai=${JSON.stringify(value)} in ${sha.slice(0, 7)} (expected 0-100).`);
    return null;
  }
  return n / 100;
}

// --- git notes ---------------------------------------------------------------
// Three notes refs can carry attribution: our own (written by `attest`), and
// git-ai's and whogitit's line-level notes. Each ref is listed once per run;
// spawning git once per commit just to find out there's no note was most of
// the cost of a backfill.

const OWN_NOTES = "ai-codekeep"; // refs/notes/ai-codekeep
const CLASSES = ["feature", "refactor", "bugfix", "bugfix-of-ai-code", "revert"];

function notesIndex(ref, root) {
  const index = new Map();
  let out = "";
  try {
    out = git(["notes", `--ref=${ref}`, "list"], root);
  } catch {
    return index; // no such notes ref
  }
  for (const line of out.split("\n")) {
    const [blob, commit] = line.trim().split(" ");
    if (blob && commit) index.set(commit, blob);
  }
  return index;
}

function readIndexedNote(index, sha, root) {
  const blob = index.get(sha);
  if (!blob) return null;
  const raw = git(["cat-file", "-p", blob], root);
  try {
    return JSON.parse(raw);
  } catch {
    return { raw };
  }
}

// Validates our own note (see DATA-MODEL.md). Anything malformed is dropped
// with a warning rather than allowed to corrupt the ledger.
function parseOwnNote(note, sha) {
  if (!note || typeof note !== "object" || note.raw) {
    if (note) console.error(`ai-codekeep: ignoring an unreadable ai-codekeep note on ${sha.slice(0, 7)}.`);
    return null;
  }
  const own = {};
  if (note.ai != null) own.ai = parseShare(note.ai, sha);
  if (note.files && typeof note.files === "object") {
    own.files = {};
    for (const [file, value] of Object.entries(note.files)) {
      const share = parseShare(value, sha);
      if (share != null) own.files[file] = share;
    }
  }
  if (CLASSES.includes(note.class)) own.class = note.class;
  if (typeof note.incident === "boolean") own.incident = note.incident;
  if (typeof note.reason === "string" && note.reason) own.reason = note.reason;
  if (typeof note.model === "string" && note.model) own.model = note.model;
  return own;
}

// Everything a run needs to attribute commits, built once.
// Attest notes fetched from a remote land in a separate tracking ref (see
// `hook install`), so incoming notes never overwrite local ones that haven't
// been pushed yet. Reading uses both, and local notes win.
const OWN_NOTES_REF = `refs/notes/${OWN_NOTES}`;
const remoteNotesRef = (remote) => `refs/notes/remotes/${remote}/${OWN_NOTES}`;

// The tip of every notes ref that can affect attribution.
function noteTips(root) {
  const tips = {};
  let out = "";
  try {
    out = git(["for-each-ref", "--format=%(refname) %(objectname)", "refs/notes/"], root);
  } catch {
    return tips;
  }
  for (const line of out.split("\n")) {
    const [ref, sha] = line.trim().split(" ");
    if (!ref || !sha) continue;
    const isRemoteOwn = ref.startsWith("refs/notes/remotes/") && ref.endsWith(`/${OWN_NOTES}`);
    if (ref === OWN_NOTES_REF || isRemoteOwn || ref === "refs/notes/ai" || ref === "refs/notes/whogitit") tips[ref] = sha;
  }
  return tips;
}

// Which commits' notes changed between two sets of tips. A notes tree names
// each note after its commit (sometimes split into folders), so a tree diff
// gives the commits directly. Returns null if an old tip is gone and the
// change can't be worked out, in which case the caller rebuilds.
function changedNoteCommits(root, oldTips, newTips) {
  const changed = new Set();
  for (const ref of new Set([...Object.keys(oldTips), ...Object.keys(newTips)])) {
    const before = oldTips[ref];
    const after = newTips[ref];
    if (before === after) continue;
    let out;
    try {
      out =
        before && after
          ? git(["diff", "--name-only", before, after], root)
          : git(["ls-tree", "-r", "--name-only", before || after], root);
    } catch {
      return null;
    }
    for (const p of out.split("\n")) {
      const sha = p.replace(/\//g, "");
      if (/^[0-9a-f]{40}$/.test(sha)) changed.add(sha);
    }
  }
  return changed;
}

function attributionContext(root, cfg, tips = noteTips(root)) {
  const own = new Map();
  for (const ref of Object.keys(tips).filter((r) => r.startsWith("refs/notes/remotes/"))) {
    for (const [commit, blob] of notesIndex(ref, root)) own.set(commit, blob);
  }
  for (const [commit, blob] of notesIndex(OWN_NOTES, root)) own.set(commit, blob);
  return {
    root,
    matchers: identityMatchers(cfg),
    notes: {
      own,
      gitAi: notesIndex("ai", root),
      whogitit: notesIndex("whogitit", root),
    },
  };
}

// Everything about one commit's attribution, shared by update and export so
// the two can never disagree.
function commitAttribution(sha, info, ctx) {
  const trailers = parseTrailers(info.message);
  const own = parseOwnNote(readIndexedNote(ctx.notes.own, sha, ctx.root), sha);
  const trailerShare = parseShare(trailers.fields.ai, sha);
  // An attest note adds to or corrects what the trailer said.
  const fields = { ...trailers.fields };
  if (own?.class) fields.class = own.class;
  if (own?.incident != null) fields.incident = String(own.incident);
  if (own?.model) fields.model = own.model;
  const attested = own && (own.ai != null || (own.files && Object.keys(own.files).length > 0));
  return {
    fields,
    reason: own?.reason ?? trailers.reason,
    lineNotes:
      readIndexedNote(ctx.notes.gitAi, sha, ctx.root) || readIndexedNote(ctx.notes.whogitit, sha, ctx.root),
    own,
    trailerShare,
    // Anything explicit (a trailer or an attest note) wins over inference.
    inferred: trailerShare == null && !attested ? inferAttribution(info, trailers, ctx.matchers) : null,
  };
}

// Precedence, most precise first: line-level notes from git-ai or whogitit,
// then our attest note (per file, then its commit-wide value), then the ai=
// trailer, then inference.
function fileAttribution(commit, filePath) {
  const noteShare = notesFileShare(commit.lineNotes, filePath);
  if (noteShare != null) return { share: noteShare, source: "notes" };
  const own = commit.own;
  if (own?.files?.[filePath] != null) return { share: own.files[filePath], source: "attested" };
  if (own?.ai != null) return { share: own.ai, source: "attested" };
  if (commit.trailerShare != null) return { share: commit.trailerShare, source: "trailer" };
  if (commit.inferred) return { share: commit.inferred.share, source: commit.inferred.source };
  return { share: null, source: null };
}

// Best-effort interop: git-ai / whogitit both publish per-line stats under
// their own notes refs. We don't assume a fixed schema: if a note has an
// aiShare-like field for a file, we prefer it over our own trailer value.
function notesFileShare(notes, filePath) {
  if (!notes || typeof notes !== "object") return null;
  const candidates = [notes.files, notes.attribution, notes.lines];
  for (const c of candidates) {
    if (c && typeof c === "object" && c[filePath]) {
      const entry = c[filePath];
      if (typeof entry.aiShare === "number") return entry.aiShare;
      if (typeof entry.ai_share === "number") return entry.ai_share;
    }
  }
  return null;
}

// --numstat shows a rename as "old => new" or "dir/{old => new}/file".
function parseRename(p) {
  if (!p.includes(" => ")) return { from: null, to: p };
  const tidy = (s) => s.replace(/\/{2,}/g, "/").replace(/^\//, "");
  const m = p.match(/^(.*)\{([^{}]*) => ([^{}]*)\}(.*)$/);
  if (m) return { from: tidy(m[1] + m[2] + m[4]), to: tidy(m[1] + m[3] + m[4]) };
  const [from, to] = p.split(" => ");
  return { from, to };
}

const COMMIT_FORMAT = "%H %at %ct %P%n%an <%ae>%n%B%x00";

function getCommitInfo(sha, root) {
  return parseCommit(
    git(["-c", "core.quotePath=false", "show", "-M", "--numstat", "--summary", `--format=${COMMIT_FORMAT}`, sha], root)
  );
}

// Reads many commits with one git process instead of one each, which is most
// of the cost of a first backfill. Commits go in on stdin, so there's no limit
// on how many; batches keep memory bounded on very large histories.
const COMMIT_BATCH = 1000;

function getCommitInfos(shas, root) {
  const infos = new Map();
  for (let i = 0; i < shas.length; i += COMMIT_BATCH) {
    const batch = shas.slice(i, i + COMMIT_BATCH);
    const raw = execFileSync(
      "git",
      // \x1e starts each commit, so the output splits cleanly.
      ["-c", "core.quotePath=false", "log", "--no-walk=unsorted", "--stdin", "-M", "--numstat", "--summary", `--format=%x1e${COMMIT_FORMAT}`],
      { cwd: root, encoding: "utf8", input: batch.join("\n") + "\n", stdio: ["pipe", "pipe", "ignore"], maxBuffer: 1 << 30 }
    );
    for (const chunk of raw.split("\x1e")) {
      if (!chunk.trim()) continue;
      const info = parseCommit(chunk.trim());
      infos.set(info.sha, info);
    }
  }
  return infos;
}

function parseCommit(raw) {
  const firstNewline = raw.indexOf("\n");
  const [head, atStr, ctStr, ...parents] = raw.slice(0, firstNewline).split(" ");
  // For a merge, git shows everything the merged branch brought in as if the
  // merge had written it. Those changes are already recorded on the branch's
  // own commits, so a merge contributes no file changes of its own.
  const isMerge = parents.filter(Boolean).length > 1;
  const secondNewline = raw.indexOf("\n", firstNewline + 1);
  const author = raw.slice(firstNewline + 1, secondNewline);
  const rest = raw.slice(secondNewline + 1);
  const sepIndex = rest.indexOf("\x00");
  const message = rest.slice(0, sepIndex).trim();
  const numstatBlock = rest.slice(sepIndex + 1).trim();
  const files = [];
  const renames = [];
  const deletedPaths = new Set();
  if (numstatBlock && !isMerge) {
    for (const line of numstatBlock.split("\n")) {
      const m = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
      if (m) {
        const added = m[1] === "-" ? 0 : parseInt(m[1], 10);
        const deleted = m[2] === "-" ? 0 : parseInt(m[2], 10);
        const { from, to } = parseRename(m[3]);
        files.push({ path: to, added, deleted, total: added + deleted });
        if (from) renames.push({ from, to });
        continue;
      }
      // --summary lines, such as " delete mode 100644 src/old.js"
      const d = line.match(/^\s*delete mode \d+ (.+)$/);
      if (d) deletedPaths.add(d[1]);
    }
  }
  for (const f of files) if (deletedPaths.has(f.path)) f.fileDeleted = true;
  return {
    sha: head,
    timestamp: parseInt(atStr, 10), // author date: when the change was written
    committedAt: parseInt(ctStr, 10), // committer date: follows rebases, used for ordering
    author,
    message,
    files,
    renames,
  };
}

function commitList(root, range, commit, state) {
  if (commit) return [git(["rev-parse", commit], root)];
  if (range) {
    const out = git(["log", "--format=%H", "--reverse", range], root);
    return out ? out.split("\n") : [];
  }
  // No explicit range: resume from the last commit a bare update reached.
  // On the very first run (no state yet) that means the whole history, so a
  // fresh install backfills instead of only ever seeing the latest commit.
  if (state.last_processed) {
    try {
      const out = git(
        ["log", "--format=%H", "--reverse", `${state.last_processed}..HEAD`],
        root
      );
      return out ? out.split("\n") : [];
    } catch {
      // The commit we resumed from no longer exists, because a rebase,
      // amend, or squash rewrote it. Rescanning the full history is safe because
      // cmdUpdate dedups against the processed set, so surviving commits
      // won't be double-counted.
      console.error(
        "ai-codekeep: the last processed commit is gone (history may have been rewritten). Rescanning the full history."
      );
    }
  }
  const out = git(["log", "--format=%H", "--reverse"], root);
  return out ? out.split("\n") : [];
}

// Bump when the cache layout changes; an older cache is rebuilt automatically.
const CACHE_SCHEMA = 5;

const CONFIDENCE_BY_SOURCE = {
  notes: "notes",
  attested: "self-attested",
  trailer: "self-attested",
  "agent-author": "inferred",
  "assisted-by": "inferred",
  "co-authored-by": "inferred",
};

// Every per-file number is a pure function of the file's history entries,
// recomputed from scratch after each update. That makes the ledger the same
// no matter what order commits were processed in. A hook recording today's
// commit before a backfill, or a merge bringing in older commits, gives the
// same result as `update --rebuild`.
function recomputeEntry(history) {
  // Newest last: committer date (follows rebases), then SHA as a stable
  // tie-break for commits made within the same second.
  history.sort((a, b) => a.at - b.at || (a.commit < b.commit ? -1 : a.commit > b.commit ? 1 : 0));
  let lines = 0;
  let weighted = 0;
  let lastAiAt = null;
  let confidence = "unknown";
  for (const h of history) {
    lines += h.lines;
    // A commit with no attribution evidence counts as human (0%).
    weighted += (h.share ?? 0) * h.lines;
    if (h.author === "ai") lastAiAt = h.at;
    if (h.source) confidence = CONFIDENCE_BY_SOURCE[h.source] ?? "unknown";
  }
  const entry = {
    ai_share: lines ? weighted / lines : 0,
    last_touched_by: history.length ? history[history.length - 1].author : null,
    last_ai_commit_at: lastAiAt,
    confidence,
    total_lines_seen: lines,
    fix_count: history.filter((h) => h.class?.startsWith("bugfix")).length,
    revert_count: history.filter((h) => h.class === "revert").length,
    incident_count: history.filter((h) => h.incident).length,
    history,
  };
  // The newest commit deleted the file. Its history still counts towards the
  // project's incident rate, but it's no longer part of the current code.
  if (history.length && history[history.length - 1].deleted) entry.deleted = true;
  return entry;
}

// --- risk -------------------------------------------------------------------
// Risk is worked out when a report runs, not stored, because it depends on
// *when* you ask: old trouble fades. That also lets `calibrate` score files as
// they stood on any past date and check what happened next.
//
// Every constant here is a starting guess. `calibrate` measures how well the
// score predicts real fixes, so they can be tuned on data instead.
const RISK = {
  halfLifeDays: 90, // an event counts half as much for every 90 days of age
  reworkWindowDays: 30, // changes within 30 days of an AI commit count as rework
  minCommits: 3, // files with fewer commits aren't ranked: too little to go on
  topShare: 0.1, // hotspots are the top 10% of ranked files...
  minRisk: 0.1, // ...that also score at least this much
};
// How much each kind of commit says "this file needed fixing".
const FIX_WEIGHT = { bugfix: 1, "bugfix-of-ai-code": 1.5, revert: 1.5 };
const DAY = 86400;

// Files that shouldn't compete for hotspot slots: generated, vendored, or not
// code at all. They stay in the ledger, but report, merge summaries, and
// calibrate leave them out. Teams change the list with `ignore`.
const DEFAULT_IGNORE = [
  "*.lock",
  "package-lock.json",
  "pnpm-lock.yaml",
  "go.sum",
  "LICENSE*",
  "COPYING*",
  "*.min.js",
  "*.min.css",
  "*.map",
  "*.snap",
];

// gitignore-style globs: `*` stays within a folder, `**` crosses folders, and
// a pattern without a slash matches a file name anywhere.
function globToRegex(glob) {
  let g = glob.replace(/\\/g, "/");
  const anchored = g.includes("/");
  if (g.startsWith("/")) g = g.slice(1);
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*" && g[i + 1] === "*") {
      i++;
      if (g[i + 1] === "/") {
        i++;
        re += "(?:.*/)?";
      } else {
        re += ".*";
      }
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(anchored ? `^${re}$` : `(^|/)${re}$`);
}

function ignoreMatcher(cfg) {
  const patterns = (cfg?.risk_ignore ?? DEFAULT_IGNORE).map(globToRegex);
  return (file) => patterns.some((re) => re.test(file));
}

function byTime(a, b) {
  return a.at - b.at || (a.commit < b.commit ? -1 : a.commit > b.commit ? 1 : 0);
}

// Scores one file as it stood at time `when` (Unix seconds).
//   ai_share     how much of the file AI wrote, weighted by lines changed
//   fix_pressure what share of its recent changes were fixes or reverts
//                (incidents count extra), with older events fading
//   rework       how much of what AI wrote was changed again within 30 days
//   risk         ai_share * the average of fix_pressure and rework
function riskAt(history, when) {
  const events = history.filter((h) => h.at <= when).sort(byTime);
  const empty = { risk: 0, ai_share: 0, fix_pressure: 0, rework: 0, commits: events.length };
  if (!events.length) return empty;
  const fade = (at) => Math.pow(0.5, (when - at) / (RISK.halfLifeDays * DAY));

  let lines = 0;
  let weighted = 0;
  let fixWeight = 0;
  let changeWeight = 0;
  for (const h of events) {
    lines += h.lines;
    weighted += (h.share ?? 0) * h.lines;
    const f = fade(h.at);
    changeWeight += f;
    fixWeight += ((FIX_WEIGHT[h.class] || 0) + (h.incident ? 1 : 0)) * f;
  }

  let aiCommits = 0;
  let reworked = 0;
  for (let i = 0; i < events.length; i++) {
    const h = events[i];
    const share = h.share ?? 0;
    if (share <= 0 || h.lines === 0) continue;
    let later = 0;
    for (let j = i + 1; j < events.length && events[j].at - h.at <= RISK.reworkWindowDays * DAY; j++) {
      later += events[j].lines;
    }
    const w = share * fade(h.at);
    aiCommits += w;
    reworked += Math.min(1, later / h.lines) * w;
  }

  // Both ratios get one extra, settled change in the denominator. With lots
  // of recent activity it hardly matters. With none, it lets old trouble
  // drain away instead of keeping the same ratio forever as everything fades
  // together.
  const aiShare = lines ? weighted / lines : 0;
  const fixPressure = Math.min(1, fixWeight / (changeWeight + 1));
  const rework = reworked / (aiCommits + 1);
  const round = (n) => Math.round(n * 100) / 100;
  return {
    risk: round(aiShare * (fixPressure + rework) / 2),
    ai_share: aiShare,
    fix_pressure: round(fixPressure),
    rework: round(rework),
    commits: events.length,
  };
}

// The 0.1-0.3 score, kept only so `calibrate` can compare old against new.
function riskV1At(history, when) {
  const events = history.filter((h) => h.at <= when);
  const lines = events.reduce((s, h) => s + h.lines, 0);
  const aiShare = lines ? events.reduce((s, h) => s + (h.share ?? 0) * h.lines, 0) / lines : 0;
  const fixes = events.filter((h) => h.class?.startsWith("bugfix")).length;
  return aiShare * Math.min(1, lines / 200) * Math.min(1, fixes / 5);
}

// Hotspots are relative to the rest of the repo: the riskiest 10% of files
// with enough history to judge, as long as they clear a minimum score.
function hotspotsOf(scored) {
  const ranked = scored.filter((f) => f.commits >= RISK.minCommits);
  const k = Math.max(1, Math.ceil(ranked.length * RISK.topShare));
  return ranked
    .filter((f) => f.risk >= RISK.minRisk)
    .sort((a, b) => b.risk - a.risk)
    .slice(0, k);
}

// Adds one commit's history entries to the ledger data. Returns the files it
// touched (callers recompute those afterwards) and any renames it contained.
function ingestCommit(sha, data, ctx, info = getCommitInfo(sha, ctx.root)) {
  const commit = commitAttribution(sha, info, ctx);
  const { fields, reason } = commit;
  const touched = [];
  for (const f of info.files) {
    if (f.total === 0 && !f.fileDeleted) continue;
    // Never track ai-codekeep's own files. Measuring its own config would
    // add noise to every report and make ledgers differ between clones,
    // depending on when the commit that enabled tracking landed.
    if (isOwnFile(f.path)) continue;
    const { share, source } = fileAttribution(commit, f.path);
    if (!data[f.path]) data[f.path] = { history: [] };
    data[f.path].history.push({
      commit: sha.slice(0, 7),
      at: info.committedAt,
      lines: f.total,
      share,
      // No attribution evidence counts as human: an untracked commit is
      // never left inheriting whoever touched the file before it.
      author: share != null && share >= 0.5 ? "ai" : "human",
      source,
      class: fields.class || null,
      incident: fields.incident === "true",
      reason,
      ...(f.fileDeleted ? { deleted: true } : {}),
    });
    touched.push(f.path);
  }
  const renames = info.renames
    .filter((r) => !isOwnFile(r.from) && !isOwnFile(r.to))
    .map((r) => ({ ...r, at: info.committedAt }));
  return { touched, renames };
}

// Keeps a file's history together across renames. Renames are stored and
// re-applied in date order on every update, so history that arrives late, for
// example from a merge, still ends up under the file's current name.
function applyRenames(data, renames, touched) {
  const ordered = [...renames].sort((a, b) => a.at - b.at || (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  for (const { from, to, at } of ordered) {
    const old = data[from];
    if (!old) continue;
    // Entries newer than the rename belong to a new file at the old path.
    const moving = old.history.filter((h) => h.at <= at);
    if (!moving.length) continue;
    const staying = old.history.filter((h) => h.at > at);
    if (!data[to]) data[to] = { history: [] };
    data[to].history.push(...moving);
    touched.add(to);
    if (staying.length) {
      old.history = staying;
      touched.add(from);
    } else {
      delete data[from];
    }
  }
}

function cmdUpdate(root, args) {
  const { dir, ledger, config, state: statePath } = paths(root);
  const rangeArg = flag(args, "--range");
  const commitArg = flag(args, "--commit");
  // --rebuild throws away the local cache and rebuilds it from the current
  // branch's history. It's the way out after heavy rebasing, or when data
  // from abandoned branches has piled up in the cache.
  const rebuild = args.includes("--rebuild");
  const say = (message) => {
    if (!args.includes("--quiet")) console.log(message);
  };
  // Opt-in and `off` are promises. A repo that never enabled tracking, or
  // turned it off, gets no files and no recorded data, even if a hook from an
  // earlier install is still running. Exit 0 so hooks stay quiet.
  const cfg = loadJSON(config, null);
  if (!cfg) {
    console.log('ai-codekeep: tracking isn\'t enabled in this repo. Run "mode standard" to turn it on.');
    return;
  }
  if (cfg.mode === "off") {
    console.log("ai-codekeep: mode is off, so nothing was recorded.");
    return;
  }
  const saved = loadJSON(statePath, {});
  // A cache written by an older version has a different layout: rebuild it.
  const fresh = rebuild || saved.schema !== CACHE_SCHEMA;
  const state = fresh ? {} : saved;
  // Every commit ever processed, so running update twice is harmless. The
  // post-commit hook and an agent may both run `update --commit HEAD` on the
  // same commit, and it must still be counted once.
  const processed = new Set(state.processed || []);
  // A fresh cache must cover the whole history, even if this run was only
  // asked about one commit. Otherwise it would shrink to that one commit.
  const targeted = !fresh && (rangeArg || commitArg);
  const candidates = commitList(root, fresh ? null : rangeArg, fresh ? null : commitArg, state);
  const shas = candidates.filter((sha) => !processed.has(sha));
  const skipped = candidates.length - shas.length;
  // Commits already in the ledger whose notes changed since the last update,
  // for example after an attest, or after a fetch brought in a teammate's
  // notes. Only those are re-read.
  const tips = noteTips(root);
  const changed = fresh ? new Set() : changedNoteCommits(root, state.notes_tips || {}, tips);
  if (changed === null) return cmdUpdate(root, [...args, "--rebuild"]);
  const renoted = [...changed].filter((sha) => processed.has(sha));
  if (shas.length === 0 && renoted.length === 0) {
    if (existsSync(ledger) && JSON.stringify(state.notes_tips || {}) !== JSON.stringify(tips)) {
      saveJSON(statePath, { ...state, notes_tips: tips });
    }
    say(
      skipped
        ? `ai-codekeep: nothing to do, ${skipped} commit(s) already in the ledger.`
        : "ai-codekeep: no commits to process."
    );
    return;
  }
  const data = fresh ? {} : loadJSON(ledger, {});
  const renames = state.renames || [];
  const ctx = attributionContext(root, cfg, tips);
  const infos = getCommitInfos([...renoted, ...shas], root);
  const touched = new Set();

  if (renoted.length) {
    const stale = new Set(renoted.map((sha) => sha.slice(0, 7)));
    for (const [file, entry] of Object.entries(data)) {
      if (!entry.history.some((h) => stale.has(h.commit))) continue;
      entry.history = entry.history.filter((h) => !stale.has(h.commit));
      touched.add(file);
    }
    for (const sha of renoted) for (const file of ingestCommit(sha, data, ctx, infos.get(sha)).touched) touched.add(file);
  }
  for (const sha of shas) {
    const result = ingestCommit(sha, data, ctx, infos.get(sha));
    for (const file of result.touched) touched.add(file);
    renames.push(...result.renames);
    processed.add(sha);
  }
  applyRenames(data, renames, touched);
  for (const file of touched) {
    if (!data[file]) continue;
    if (data[file].history.length) data[file] = recomputeEntry(data[file].history);
    else delete data[file];
  }

  ensureLocalIgnores(dir);
  saveJSON(ledger, data);
  // Only a full catch-up to HEAD may advance last_processed. A targeted
  // --commit/--range run only looked at the commits it was given, so letting
  // it jump last_processed to HEAD would make the next bare update silently
  // skip everything in between.
  const newState = { ...state, schema: CACHE_SCHEMA, processed: [...processed], renames, notes_tips: tips };
  if (!targeted) {
    newState.last_processed = git(["rev-parse", "HEAD"], root);
  }
  saveJSON(statePath, newState);
  say(
    `ai-codekeep: updated ledger for ${shas.length} commit(s)` +
      (renoted.length ? `, re-read ${renoted.length} with changed notes` : "") +
      (skipped ? ` (${skipped} already processed, skipped)` : "") +
      `, ${Object.keys(data).length} file(s) tracked.`
  );
}

// What a range of commits (usually a branch, base..head) did to the codebase.
// This is the merge summary. Because every ledger field is calculated from
// history alone, "before" is exact: the same file recalculated without the
// range's commits.
function reportRange(root, data, range, asJson) {
  const out = git(["log", "--format=%H", range], root);
  const shas = out ? out.split("\n") : [];
  const inRange = new Set(shas.map((s) => s.slice(0, 7)));
  const processed = new Set(loadJSON(paths(root).state, {}).processed || []);
  const notIngested = shas.filter((s) => !processed.has(s)).length;

  let lines = 0;
  let weighted = 0;
  const fixCommits = new Set();
  const aiFixCommits = new Set();
  const touched = [];
  for (const [file, entry] of Object.entries(data)) {
    const mine = entry.history.filter((h) => inRange.has(h.commit));
    if (!mine.length) continue;
    touched.push(file);
    for (const h of mine) {
      lines += h.lines;
      weighted += (h.share ?? 0) * h.lines;
      if (h.class?.startsWith("bugfix")) fixCommits.add(h.commit);
      if (h.class === "bugfix-of-ai-code") aiFixCommits.add(h.commit);
    }
  }
  // Hotspots are relative to the whole repo, so score every current file
  // with and without the range's commits, then compare the two hotspot lists.
  const now = Date.now() / 1000;
  const ignored = ignoreMatcher(loadJSON(paths(root).config, {}));
  const live = Object.entries(data).filter(([file, e]) => !e.deleted && !ignored(file));
  const scoresAfter = live.map(([file, e]) => ({ file, ...riskAt(e.history, now) }));
  const scoresBefore = live.map(([file, e]) => ({
    file,
    ...riskAt(e.history.filter((h) => !inRange.has(h.commit)), now),
  }));
  const hotAfter = hotspotsOf(scoresAfter);
  const hotBefore = new Map(hotspotsOf(scoresBefore).map((f) => [f.file, f]));
  const riskBefore = new Map(scoresBefore.map((f) => [f.file, f.risk]));
  const touchedSet = new Set(touched);
  const newHotspots = [];
  const worsened = [];
  for (const f of hotAfter) {
    if (!touchedSet.has(f.file)) continue;
    const before = riskBefore.get(f.file) ?? 0;
    if (!hotBefore.has(f.file)) newHotspots.push({ file: f.file, before, after: f.risk });
    else if (f.risk > before) worsened.push({ file: f.file, before, after: f.risk });
  }
  const summary = {
    range,
    commits: shas.length,
    commits_not_in_ledger: notIngested,
    files_touched: touched.length,
    ai_share_of_changes: lines ? weighted / lines : 0,
    fixes: fixCommits.size,
    fixes_of_ai_code: aiFixCommits.size,
    new_hotspots: newHotspots,
    worsened_hotspots: worsened,
  };
  if (asJson) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }
  console.log(`Range ${range}: ${shas.length} commit(s), ${touched.length} file(s) touched`);
  if (notIngested) console.log(`  ${notIngested} commit(s) are not in the ledger yet. Run "update" first for a complete summary.`);
  console.log(`AI share of changes in range: ${(summary.ai_share_of_changes * 100).toFixed(1)}%`);
  console.log(`Fixes in range: ${summary.fixes} (of AI-authored code: ${summary.fixes_of_ai_code})`);
  const show = (label, list) => {
    console.log(list.length ? `${label}:` : `${label}: none`);
    for (const h of list) console.log(`  ${h.file}  (risk went from ${h.before.toFixed(2)} to ${h.after.toFixed(2)})`);
  };
  show("New hotspots", newHotspots);
  show("Worsened hotspots", worsened);
}

function cmdReport(root, args) {
  const { ledger, config } = paths(root);
  if (!existsSync(ledger)) {
    console.log(
      existsSync(config)
        ? 'ai-codekeep: there is no ledger yet. Run "update" first.'
        : 'ai-codekeep: tracking isn\'t enabled in this repo. Run "mode standard" to turn it on.'
    );
    return;
  }
  const data = loadJSON(ledger, {});
  const range = flag(args, "--range");
  if (range) return reportRange(root, data, range, args.includes("--json"));
  const all = Object.entries(data).map(([file, e]) => ({ file, ...e }));
  // Deleted and ignored files still count towards the incident rate, but
  // everything about the current code (hotspots, AI share, unreviewed debt)
  // leaves them out.
  const ignored = ignoreMatcher(loadJSON(config, {}));
  const ignoredCount = all.filter((f) => !f.deleted && ignored(f.file)).length;
  const files = all.filter((f) => !f.deleted && !ignored(f.file));
  const now = Date.now() / 1000;
  for (const f of files) {
    const r = riskAt(f.history, now);
    Object.assign(f, { risk_score: r.risk, fix_pressure: r.fix_pressure, rework: r.rework });
  }
  files.sort((a, b) => b.risk_score - a.risk_score || (a.file < b.file ? -1 : 1));

  const topN = parseInt(flag(args, "--top") || "10", 10);
  const asJson = args.includes("--json");

  const totalLines = files.reduce((s, f) => s + f.total_lines_seen, 0);
  const weightedAi = files.reduce((s, f) => s + f.ai_share * f.total_lines_seen, 0);
  const projectAiShare = totalLines ? weightedAi / totalLines : 0;
  const hotspots = hotspotsOf(files.map((f) => ({ file: f.file, risk: f.risk_score, commits: f.history.length })));
  const unreviewed = files.filter((f) => f.last_touched_by === "ai" && f.history.every((h) => h.author === "ai"));

  // Feedback-loop latency: how long AI-authored code has sat since the
  // most recent AI commit touched it, in whole days. Only meaningful for
  // files where AI wrote the newest commit (last_touched_by === "ai"). Once a
  // person has touched the file since, this resets.
  const nowSeconds = Date.now() / 1000;
  for (const f of files) {
    f.days_since_ai_touch =
      f.last_touched_by === "ai" && f.last_ai_commit_at
        ? Math.floor((nowSeconds - f.last_ai_commit_at) / 86400)
        : null;
  }
  const staleness = unreviewed
    .map((f) => f.days_since_ai_touch)
    .filter((d) => d != null);
  const oldestUnreviewedDays = staleness.length ? Math.max(...staleness) : null;

  // Attribution-segmented incident rate: a git-only approximation of DORA's
  // Change Failure Rate, split by who authored the commit. Only meaningful
  // once at least one commit has actually been marked as an incident.
  // Until then it's left out instead of showing a misleading 0%.
  const commitsByAuthor = { ai: 0, human: 0 };
  const incidentsByAuthor = { ai: 0, human: 0 };
  for (const f of all) {
    for (const h of f.history) {
      if (h.author !== "ai" && h.author !== "human") continue;
      commitsByAuthor[h.author] += 1;
      if (h.incident) incidentsByAuthor[h.author] += 1;
    }
  }
  const totalIncidents = incidentsByAuthor.ai + incidentsByAuthor.human;
  const incidentRate = totalIncidents
    ? {
        ai: commitsByAuthor.ai ? incidentsByAuthor.ai / commitsByAuthor.ai : 0,
        human: commitsByAuthor.human ? incidentsByAuthor.human / commitsByAuthor.human : 0,
      }
    : null;

  // How much of the picture rests on inference rather than explicit
  // attribution. Reported so nobody mistakes estimates for measurements.
  const inferredCommits = new Set();
  for (const f of all) {
    for (const h of f.history) if (INFERRED_SOURCES.has(h.source)) inferredCommits.add(h.commit);
  }

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          project_ai_share: projectAiShare,
          hotspot_count: hotspots.length,
          hotspots: hotspots.map((h) => h.file),
          unreviewed_ai_debt: unreviewed.length,
          unreviewed_ai_debt_oldest_days: oldestUnreviewedDays,
          incident_rate_by_attribution: incidentRate,
          inferred_commits: inferredCommits.size,
          ignored_files: ignoredCount,
          files: files.slice(0, topN),
        },
        null,
        2
      )
    );
    return;
  }

  console.log(
    `Hotspots: ${hotspots.length ? hotspots.map((h) => h.file).join(", ") : "none"}` +
      ` (the riskiest ${RISK.topShare * 100}% of files with ${RISK.minCommits}+ commits, scoring at least ${RISK.minRisk})`
  );
  console.log(
    `Unreviewed AI debt (never touched by a human): ${unreviewed.length}` +
      (oldestUnreviewedDays != null ? `, oldest ${oldestUnreviewedDays}d untouched` : "")
  );
  if (incidentRate) {
    console.log(
      `Incident rate: AI-written ${(incidentRate.ai * 100).toFixed(1)}%, human-written ${(incidentRate.human * 100).toFixed(1)}% (of each group's commits)`
    );
  }
  if (inferredCommits.size) {
    console.log(
      `Inferred from other tools' AI disclosures: ${inferredCommits.size} commit(s). Their shares are estimates.`
    );
  }
  console.log("");
  console.log("Top files by risk score:");
  for (const f of files.slice(0, topN)) {
    const staleNote = f.days_since_ai_touch != null ? `, untouched ${f.days_since_ai_touch}d` : "";
    console.log(
      `  ${f.risk_score.toFixed(2)}  ${f.file}  (ai ${(f.ai_share * 100).toFixed(0)}%, fixes ${f.fix_count}, rework ${(f.rework * 100).toFixed(0)}%, last touched by ${f.last_touched_by}${staleNote})`
    );
  }
  // Deliberately last: the aggregate is the least actionable number here.
  console.log("");
  console.log(`Project AI share: ${(projectAiShare * 100).toFixed(1)}%`);
  if (ignoredCount) console.log(`${ignoredCount} file(s) left out by ignore patterns (see "ignore list").`);
}

function cmdMode(root, args) {
  const { dir, config } = paths(root);
  const current = loadJSON(config, { mode: "off" });
  const level = args[0];
  if (!level) {
    console.log(`ai-codekeep: current mode is "${current.mode}".`);
    return;
  }
  if (!MODES.includes(level)) {
    console.error(`ai-codekeep: unknown mode "${level}". Valid modes: ${MODES.join(", ")}`);
    process.exit(1);
  }
  ensureLocalIgnores(dir);
  saveJSON(config, { ...current, mode: level, updated: new Date().toISOString() });
  console.log(`ai-codekeep: mode set to "${level}".`);
}

function cmdAskForMessage(root, args) {
  const { config } = paths(root);
  const current = loadJSON(config, { mode: "off" });
  const value = args[0];
  if (!value) {
    console.log(`ai-codekeep: ask-for-message is "${current.ask_for_commit_message ? "on" : "off"}".`);
    return;
  }
  if (value !== "on" && value !== "off") {
    console.error("ai-codekeep: usage: ask-for-message <on|off>");
    process.exit(1);
  }
  saveJSON(config, { ...current, ask_for_commit_message: value === "on", updated: new Date().toISOString() });
  console.log(`ai-codekeep: ask-for-message set to "${value}".`);
}

function cmdInfer(root, args) {
  const { config, ledger } = paths(root);
  const current = loadJSON(config, { mode: "off" });
  const [action, pattern] = args;
  const save = (next) => saveJSON(config, { ...next, updated: new Date().toISOString() });
  // The ledger is a cache built from history. After anything that changes
  // how history is read, rebuild it. Otherwise the setting would only affect
  // future commits, and the report would quietly mix both rules.
  const rebuildIfPresent = () => {
    if (existsSync(ledger)) cmdUpdate(root, ["--rebuild"]);
  };

  if (!action) {
    const extra = current.extra_ai_identities || [];
    console.log(
      `ai-codekeep: inference is ${current.infer_ai_identities ? "on" : "off"}` +
        (extra.length ? ` (${extra.length} custom pattern(s))` : "") +
        "."
    );
    return;
  }
  if (action === "on" || action === "off") {
    if (!existsSync(config)) {
      console.error('ai-codekeep: tracking isn\'t enabled in this repo. Run "mode standard" first.');
      process.exit(1);
    }
    save({ ...current, infer_ai_identities: action === "on" });
    console.log(`ai-codekeep: inference ${action}.`);
    rebuildIfPresent();
    return;
  }
  if (action === "list") {
    const file = new URL("../assets/ai-identities.json", import.meta.url);
    for (const i of JSON.parse(readFileSync(file, "utf8")).identities) console.log(`  ${i.tool}: ${i.pattern}`);
    for (const p of current.extra_ai_identities || []) console.log(`  (custom): ${p}`);
    return;
  }
  if (action === "add" || action === "remove") {
    if (!pattern) {
      console.error(`ai-codekeep: usage: infer ${action} <regex>`);
      process.exit(1);
    }
    const extra = new Set(current.extra_ai_identities || []);
    if (action === "add") {
      try {
        new RegExp(pattern, "i");
      } catch (e) {
        console.error(`ai-codekeep: not a valid regular expression: ${e.message}`);
        process.exit(1);
      }
      extra.add(pattern);
    } else if (!extra.delete(pattern)) {
      console.error("ai-codekeep: no such custom pattern.");
      process.exit(1);
    }
    save({ ...current, extra_ai_identities: [...extra] });
    console.log(`ai-codekeep: pattern ${action === "add" ? "added" : "removed"}.`);
    if (current.infer_ai_identities) rebuildIfPresent();
    return;
  }
  console.error("ai-codekeep: usage: infer [on|off|list|add <regex>|remove <regex>]");
  process.exit(1);
}

function cmdIgnore(root, args) {
  const { config } = paths(root);
  const cfg = loadJSON(config, null);
  if (!cfg) fail('tracking isn\'t enabled in this repo. Run "mode standard" first.');
  const [action = "list", pattern] = args;
  const current = cfg.risk_ignore ?? DEFAULT_IGNORE;

  if (action === "list") {
    console.log(`ai-codekeep: ${cfg.risk_ignore ? "ignore patterns" : "default ignore patterns"} (left out of risk ranking):`);
    for (const p of current) console.log(`  ${p}`);
    return;
  }
  if (action === "add" || action === "remove") {
    if (!pattern) fail(`usage: ignore ${action} <glob>`);
    const next = new Set(current);
    if (action === "add") next.add(pattern);
    else if (!next.delete(pattern)) fail(`"${pattern}" isn't in the ignore list.`);
    saveJSON(config, { ...cfg, risk_ignore: [...next], updated: new Date().toISOString() });
    console.log(`ai-codekeep: ${action === "add" ? "added" : "removed"} "${pattern}".`);
    return;
  }
  if (action === "reset") {
    const { risk_ignore, ...rest } = cfg;
    saveJSON(config, { ...rest, updated: new Date().toISOString() });
    console.log("ai-codekeep: back to the default ignore patterns.");
    return;
  }
  fail("usage: ignore [list|add <glob>|remove <glob>|reset]");
}

function cmdStatus(root) {
  const { ledger, config } = paths(root);
  const cfg = loadJSON(config, { mode: "off" });
  const data = loadJSON(ledger, {});
  console.log(`mode: ${cfg.mode}`);
  console.log(`ask-for-message: ${cfg.ask_for_commit_message ? "on" : "off"}`);
  console.log(`infer from other AI disclosures: ${cfg.infer_ai_identities ? "on" : "off"}`);
  console.log(`attested commits: ${notesIndex(OWN_NOTES, root).size}`);
  console.log(`files tracked: ${Object.keys(data).length}`);
}

function isOwnFile(filePath) {
  return filePath === ".ai-codekeep" || filePath.startsWith(".ai-codekeep/");
}

// --- git hook ---------------------------------------------------------------
// The vendor-neutral way to keep the ledger current: a post-commit hook fires
// no matter which agent (or human) made the commit. Our block is fenced with
// markers so install is idempotent and uninstall leaves other hooks intact.

const HOOK_START = "# >>> ai-codekeep >>>";
const HOOK_END = "# <<< ai-codekeep <<<";

function stripHookBlock(text) {
  const start = text.indexOf(HOOK_START);
  const end = text.indexOf(HOOK_END);
  if (start === -1 || end === -1) return text;
  return (text.slice(0, start) + text.slice(end + HOOK_END.length)).replace(/\n{3,}/g, "\n\n");
}

// The lines each hook runs. `self` is this script's absolute path.
const HOOK_BODIES = {
  // Never fail the commit, but never fail silently either: if node isn't on
  // the hook's PATH (some GUI git clients) or a plugin update moved the
  // script, say so on stderr where the committer will see it.
  "post-commit": (self) => [
    `if command -v node >/dev/null 2>&1 && [ -f "${self}" ]; then`,
    `  node "${self}" update --commit HEAD >/dev/null 2>&1 || true`,
    "else",
    `  echo "ai-codekeep: hook skipped because node or ${self} could not be found. Run 'hook install' again." >&2`,
    "fi",
  ],
  // Sends attest notes along with every push. It never stops the push, and
  // the variable keeps it from running again for the notes push itself.
  "pre-push": (self) => [
    `if [ -z "$AI_CODEKEEP_PUSHING" ] && command -v node >/dev/null 2>&1 && [ -f "${self}" ]; then`,
    `  node "${self}" notes push "$1" --quiet || true`,
    "fi",
  ],
};

function hookFilePath(root, name) {
  // --git-path honours core.hooksPath, so we land wherever this repo's hooks
  // actually run from.
  return path.join(path.resolve(root, git(["rev-parse", "--git-path", "hooks"], root)), name);
}

function readHook(file) {
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

// The fetch refspec that brings a remote's attest notes into its tracking ref
// on every `git fetch` and `git pull`.
const notesFetchSpec = (remote) => `+${OWN_NOTES_REF}:${remoteNotesRef(remote)}`;

function fetchSpecs(root, remote) {
  try {
    return git(["config", "--get-all", `remote.${remote}.fetch`], root).split("\n");
  } catch {
    return [];
  }
}

function cmdHook(root, args) {
  const action = args[0] || "status";
  const hooks = Object.keys(HOOK_BODIES).map((name) => {
    const file = hookFilePath(root, name);
    const text = readHook(file);
    return { name, file, text, installed: text.includes(HOOK_START) };
  });

  if (action === "status") {
    for (const h of hooks) {
      if (!h.installed) {
        console.log(`ai-codekeep: ${h.name} hook is not installed (${h.file}).`);
        continue;
      }
      // Plugin and skill updates can move the installed script; a hook still
      // pointing at the old path is installed but does nothing.
      const target = h.text.match(/node "([^"]+)" (update|notes)/)?.[1];
      const ok = target && existsSync(target);
      console.log(
        `ai-codekeep: ${h.name} hook is installed (${h.file})` +
          (ok ? "." : `, but the file it runs is missing (${target}). Run "hook install" again.`)
      );
    }
    for (const remote of namedRemotes(root)) {
      const on = fetchSpecs(root, remote).includes(notesFetchSpec(remote));
      console.log(`ai-codekeep: attest notes are ${on ? "" : "not "}fetched automatically from ${remote}.`);
    }
    return;
  }

  if (action === "uninstall") {
    let removed = 0;
    for (const h of hooks) {
      if (!h.installed) continue;
      const rest = stripHookBlock(h.text);
      if (rest.replace(/^#!.*$/m, "").trim() === "") rmSync(h.file);
      else writeFileSync(h.file, rest, "utf8");
      removed++;
    }
    for (const remote of namedRemotes(root)) {
      if (!fetchSpecs(root, remote).includes(notesFetchSpec(remote))) continue;
      const pattern = "^" + notesFetchSpec(remote).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$";
      git(["config", "--unset", `remote.${remote}.fetch`, pattern], root);
      removed++;
    }
    console.log(removed ? "ai-codekeep: hooks and notes fetching removed." : "ai-codekeep: nothing to remove.");
    return;
  }

  if (action !== "install") fail("usage: hook <install|uninstall|status>");
  if (!existsSync(paths(root).config)) fail('tracking isn\'t enabled in this repo. Run "mode standard" first.');

  // Forward slashes work for node on every platform, and keep the path free
  // of backslash escapes inside the sh script.
  const self = fileURLToPath(import.meta.url).replace(/\\/g, "/");
  for (const h of hooks) {
    const base = h.installed ? stripHookBlock(h.text) : h.text;
    const header = base.trim() === "" ? "#!/bin/sh\n" : base.endsWith("\n") ? base : base + "\n";
    const block = [HOOK_START, ...HOOK_BODIES[h.name](self), HOOK_END, ""].join("\n");
    mkdirSync(path.dirname(h.file), { recursive: true });
    writeFileSync(h.file, header + block, "utf8");
    try {
      chmodSync(h.file, 0o755);
    } catch {
      // Windows has no exec bit; Git for Windows runs hooks via sh regardless.
    }
    console.log(`ai-codekeep: ${h.name} hook ${h.installed ? "updated" : "installed"} at ${h.file}.`);
  }
  for (const remote of namedRemotes(root)) {
    if (fetchSpecs(root, remote).includes(notesFetchSpec(remote))) continue;
    git(["config", "--add", `remote.${remote}.fetch`, notesFetchSpec(remote)], root);
    console.log(`ai-codekeep: attest notes will be fetched automatically from ${remote}.`);
  }
  keepNotesThroughRewrites(root);
}

// --- Agent Trace export -----------------------------------------------------
// Emits one Agent Trace record (https://agent-trace.dev, v0.1 RFC) per commit
// as JSON Lines, so ai-codekeep's attestations are readable by any tool that
// speaks the spec. Ranges are the exact lines each commit added; the
// contributor type comes from that commit's ai= attestation.

const AGENT_TRACE_VERSION = "0.1"; // the schema's pattern is ^[0-9]+\.[0-9]+$

function deterministicUuid(sha) {
  // Name-based (v5-shaped) id so re-exporting a commit yields the same id.
  const h = createHash("sha1").update(`ai-codekeep:${sha}`).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

// The exact lines each commit added, for many commits with one git process.
// With --unified=0 each hunk header's "+start,count" is precisely the block
// of lines a commit added, numbered against that commit's own revision. git
// log shows no diff for merges, so merges get no ranges.
function addedRangesFor(shas, root) {
  const result = new Map();
  for (let i = 0; i < shas.length; i += COMMIT_BATCH) {
    const raw = execFileSync(
      "git",
      ["-c", "core.quotePath=false", "log", "--no-walk=unsorted", "--stdin", "-p", "--unified=0", "--no-color", "--no-ext-diff", "--format=%x1e%H"],
      { cwd: root, encoding: "utf8", input: shas.slice(i, i + COMMIT_BATCH).join("\n") + "\n", stdio: ["pipe", "pipe", "ignore"], maxBuffer: 1 << 30 }
    );
    for (const chunk of raw.split("\x1e")) {
      const newline = chunk.indexOf("\n");
      if (newline === -1) continue;
      result.set(chunk.slice(0, newline).trim(), parseAddedRanges(chunk.slice(newline + 1)));
    }
  }
  return result;
}

function parseAddedRanges(raw) {
  const byFile = new Map();
  let current = null;
  for (const line of raw.split("\n")) {
    if (line.startsWith("+++ ")) {
      // git appends a tab after file names that contain spaces.
      current = line.startsWith("+++ b/") ? line.slice(6).replace(/\t$/, "") : null;
      continue;
    }
    const m = current && line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (!m) continue;
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    if (count === 0) continue;
    if (!byFile.has(current)) byFile.set(current, []);
    byFile.get(current).push({ start_line: start, end_line: start + count - 1 });
  }
  return byFile;
}

function contributorFor(share, model) {
  // Agent Trace has an explicit "unknown", so a commit with no attribution
  // is exported as unknown instead of being guessed as human.
  let type = "unknown";
  if (share != null) type = share >= 1 ? "ai" : share <= 0 ? "human" : "mixed";
  const contributor = { type };
  if (model && (type === "ai" || type === "mixed")) contributor.model_id = model.slice(0, 250);
  return contributor;
}

function cmdExport(root, args) {
  if (!args.includes("--agent-trace")) {
    console.error("ai-codekeep: usage: export --agent-trace [--range A..B]");
    process.exit(1);
  }
  const range = flag(args, "--range");
  const out = git(range ? ["log", "--format=%H", "--reverse", range] : ["log", "--format=%H", "--reverse"], root);
  const shas = out ? out.split("\n") : [];
  const ctx = attributionContext(root, loadJSON(paths(root).config, {}));
  const infos = getCommitInfos(shas, root);
  const ranges = addedRangesFor(shas, root);

  for (const sha of shas) {
    const info = infos.get(sha) || getCommitInfo(sha, root);
    const commit = commitAttribution(sha, info, ctx);
    const { fields, reason, inferred } = commit;

    const files = [];
    for (const [filePath, fileRanges] of ranges.get(sha) || new Map()) {
      if (isOwnFile(filePath)) continue;
      const { share } = fileAttribution(commit, filePath);
      files.push({ path: filePath, conversations: [{ contributor: contributorFor(share, fields.model), ranges: fileRanges }] });
    }
    if (files.length === 0) continue;

    const record = {
      version: AGENT_TRACE_VERSION,
      id: deterministicUuid(sha),
      timestamp: new Date(info.timestamp * 1000).toISOString(),
      vcs: { type: "git", revision: sha },
      tool: { name: "ai-codekeep", version: VERSION },
      files,
    };
    const extra = {};
    if (fields.class) extra.class = fields.class;
    if (fields.incident === "true") extra.incident = true;
    if (reason) extra.reason = reason;
    if (fields.session) extra.session = fields.session;
    if (commit.own) extra.attested = true;
    if (inferred) {
      extra.inferred_from = inferred.source;
      extra.inferred_via = inferred.via;
    }
    if (Object.keys(extra).length) record.metadata = { "ai-codekeep": extra };
    process.stdout.write(JSON.stringify(record) + "\n");
  }
}

// --- calibrate --------------------------------------------------------------
// Checks whether the risk score predicts anything. It replays history: at a
// series of past dates it scores every file as it stood then, flags the
// hotspots, and checks which files really needed a fix in the months after.
// If flagged files needed fixes no more often than files in general, the
// score isn't telling you anything yet.

function isFixEvent(h) {
  return Boolean(h.class?.startsWith("bugfix") || h.class === "revert" || h.incident);
}

function cmdCalibrate(root, args) {
  const { ledger, config } = paths(root);
  if (!existsSync(ledger)) {
    console.log(
      existsSync(config)
        ? 'ai-codekeep: there is no ledger yet. Run "update" first.'
        : 'ai-codekeep: tracking isn\'t enabled in this repo. Run "mode standard" to turn it on.'
    );
    return;
  }
  const horizonDays = Number(flag(args, "--horizon") ?? 90);
  const stepDays = Number(flag(args, "--step") ?? 30);
  if (!(horizonDays > 0) || !(stepDays > 0)) fail("calibrate: --horizon and --step must be positive numbers of days.");
  const asJson = args.includes("--json");

  const files = Object.entries(loadJSON(ledger, {})).map(([file, e]) => ({ file, history: [...e.history].sort(byTime) }));
  const ignored = ignoreMatcher(loadJSON(config, {}));
  let first = Infinity;
  let last = -Infinity;
  let fixesInHistory = 0;
  for (const f of files) {
    for (const h of f.history) {
      first = Math.min(first, h.at);
      last = Math.max(last, h.at);
      if (isFixEvent(h)) fixesInHistory++;
    }
  }
  const spanDays = Number.isFinite(first) ? Math.floor((last - first) / DAY) : 0;
  const checkpoints = [];
  for (let t = last - horizonDays * DAY; t > first; t -= stepDays * DAY) checkpoints.unshift(t);

  const totals = { ranked: 0, rankedFixed: 0, v2Flagged: 0, v2Hits: 0, v1Flagged: 0, v1Hits: 0, used: 0 };
  for (const t of checkpoints) {
    const ranked = [];
    for (const f of files) {
      const past = f.history.filter((h) => h.at <= t);
      if (past.length < RISK.minCommits || past[past.length - 1].deleted || ignored(f.file)) continue;
      ranked.push({
        file: f.file,
        risk: riskAt(past, t).risk,
        v1: riskV1At(past, t),
        commits: past.length,
        fixedLater: f.history.some((h) => h.at > t && h.at <= t + horizonDays * DAY && isFixEvent(h)),
      });
    }
    if (!ranked.length) continue;
    totals.used++;
    totals.ranked += ranked.length;
    totals.rankedFixed += ranked.filter((f) => f.fixedLater).length;
    // Both scores flag the same number of files, so they're compared fairly.
    const k = Math.max(1, Math.ceil(ranked.length * RISK.topShare));
    const v2 = hotspotsOf(ranked);
    const v1 = ranked.filter((f) => f.v1 > 0).sort((a, b) => b.v1 - a.v1).slice(0, k);
    totals.v2Flagged += v2.length;
    totals.v2Hits += v2.filter((f) => f.fixedLater).length;
    totals.v1Flagged += v1.length;
    totals.v1Hits += v1.filter((f) => f.fixedLater).length;
  }

  const rate = (hits, n) => (n ? hits / n : null);
  const baseline = rate(totals.rankedFixed, totals.ranked);
  const v2Rate = rate(totals.v2Hits, totals.v2Flagged);
  const v1Rate = rate(totals.v1Hits, totals.v1Flagged);
  const lift = (r) => (r != null && baseline ? Math.round((r / baseline) * 100) / 100 : null);
  const result = {
    horizon_days: horizonDays,
    step_days: stepDays,
    history_days: spanDays,
    fixes_in_history: fixesInHistory,
    checkpoints: totals.used,
    baseline_fix_rate: baseline,
    current_score: { flagged: totals.v2Flagged, later_fixed: totals.v2Hits, fix_rate: v2Rate, lift: lift(v2Rate) },
    old_score: { flagged: totals.v1Flagged, later_fixed: totals.v1Hits, fix_rate: v1Rate, lift: lift(v1Rate) },
  };
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (!totals.used) {
    console.log(
      `ai-codekeep: not enough history to calibrate. It needs files with ${RISK.minCommits}+ commits and more than ` +
        `${horizonDays} days between the first and last commit, and this ledger spans ${spanDays} days. ` +
        "Try a shorter --horizon, or come back once there's more history."
    );
    return;
  }
  const pct = (r) => (r == null ? "n/a" : `${(r * 100).toFixed(0)}%`);
  console.log(`Calibration: ${totals.used} checkpoint(s), every ${stepDays} days, each looking ${horizonDays} days ahead.`);
  console.log(`  Ranked files per checkpoint: ${(totals.ranked / totals.used).toFixed(1)} on average.`);
  console.log(
    `  Hotspots that needed a fix within ${horizonDays} days: ${totals.v2Hits} of ${totals.v2Flagged} (${pct(v2Rate)}) with the current score, ` +
      `${totals.v1Hits} of ${totals.v1Flagged} (${pct(v1Rate)}) with the old one.`
  );
  console.log(`  Any ranked file that needed a fix (the baseline): ${totals.rankedFixed} of ${totals.ranked} (${pct(baseline)}).`);
  if (baseline) {
    console.log(`  Lift over the baseline: ${lift(v2Rate) ?? "n/a"}x for the current score, ${lift(v1Rate) ?? "n/a"}x for the old one.`);
  }
  if (!fixesInHistory) {
    console.log("  No commit in this history is marked as a fix, so there's nothing to predict yet.");
  } else if (totals.v2Flagged < 10) {
    console.log("  Fewer than 10 files were flagged in total, so these numbers are still noisy.");
  }
}

// --- attest -----------------------------------------------------------------
// Records attribution for a commit after it was made, in a git note, without
// touching the commit message. It's for when the message can't carry the
// trailer (someone else commits, or a project allows no trailers), for giving
// each file its own share, and for correcting a commit's attribution.

function fail(message) {
  console.error(`ai-codekeep: ${message}`);
  process.exit(1);
}

const ATTEST_USAGE =
  "usage: attest <commit> [--ai N] [--file PATH=N ...] [--class C] [--incident] [--reason TEXT] [--model ID] [--force] | attest <commit> --show";

function parseAttestArgs(args) {
  const opts = { files: {} };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const value = () => {
      if (i + 1 >= args.length) fail(`attest: ${arg} needs a value.`);
      return args[++i];
    };
    if (arg === "--ai") opts.ai = value();
    else if (arg === "--file") {
      const pair = value();
      const eq = pair.lastIndexOf("=");
      if (eq <= 0) fail("attest: --file takes PATH=SHARE, for example --file src/app.js=80.");
      opts.files[pair.slice(0, eq).replace(/\\/g, "/")] = pair.slice(eq + 1);
    } else if (arg === "--class") opts.class = value();
    else if (arg === "--reason") opts.reason = value();
    else if (arg === "--model") opts.model = value();
    else if (arg === "--incident") opts.incident = true;
    else if (arg === "--force") opts.force = true;
    else if (arg === "--show") opts.show = true;
    else if (arg.startsWith("--")) fail(`attest: unknown option ${arg}.`);
    else if (!opts.commit) opts.commit = arg;
    else fail(`attest: unexpected argument ${arg}.`);
  }
  return opts;
}

function shareArg(value, what) {
  const n = Number(String(value).replace(/%$/, ""));
  if (!Number.isFinite(n) || n < 0 || n > 100) fail(`attest: ${what} must be a number from 0 to 100.`);
  return n;
}

// git only carries notes through `commit --amend` and `rebase` for refs listed
// in notes.rewriteRef, so make sure ours is one of them.
function keepNotesThroughRewrites(root) {
  const ref = `refs/notes/${OWN_NOTES}`;
  let current = "";
  try {
    current = git(["config", "--get-all", "notes.rewriteRef"], root);
  } catch {
    // not set yet
  }
  if (!current.split("\n").includes(ref)) git(["config", "--add", "notes.rewriteRef", ref], root);
}

function cmdAttest(root, args) {
  const opts = parseAttestArgs(args);
  if (!opts.commit) fail(ATTEST_USAGE);
  const cfg = loadJSON(paths(root).config, null);
  if (!cfg) fail('tracking isn\'t enabled in this repo. Run "mode standard" first.');
  if (cfg.mode === "off") fail("mode is off, so nothing can be recorded.");
  let sha;
  try {
    sha = git(["rev-parse", "--verify", `${opts.commit}^{commit}`], root);
  } catch {
    fail(`attest: ${opts.commit} is not a commit.`);
  }
  const short = sha.slice(0, 7);
  const existing = notesIndex(OWN_NOTES, root).has(sha);

  if (opts.show) {
    console.log(existing ? git(["notes", `--ref=${OWN_NOTES}`, "show", sha], root) : `ai-codekeep: ${short} has no attest note.`);
    return;
  }
  if (opts.ai == null && Object.keys(opts.files).length === 0) {
    fail("attest: give --ai N, at least one --file PATH=N, or both.");
  }
  if (existing && !opts.force) {
    fail(`attest: ${short} already has an attest note. Use --show to see it, or --force to replace it.`);
  }

  const note = {};
  if (opts.ai != null) note.ai = shareArg(opts.ai, "--ai");
  if (Object.keys(opts.files).length) {
    const changed = new Set(getCommitInfo(sha, root).files.map((f) => f.path));
    note.files = {};
    for (const [file, value] of Object.entries(opts.files)) {
      if (!changed.has(file)) fail(`attest: ${file} wasn't changed in ${short}. Changed files: ${[...changed].join(", ") || "none"}.`);
      note.files[file] = shareArg(value, `--file ${file}`);
    }
  }
  if (opts.class) {
    if (!CLASSES.includes(opts.class)) fail(`attest: --class must be one of ${CLASSES.join(", ")}.`);
    note.class = opts.class;
  }
  if (opts.incident) note.incident = true;
  if (opts.reason) note.reason = opts.reason;
  if (opts.model) note.model = opts.model;
  note.by = `ai-codekeep ${VERSION}`;

  git(["notes", `--ref=${OWN_NOTES}`, "add", "-f", "-m", JSON.stringify(note), sha], root);
  keepNotesThroughRewrites(root);
  // The note changed, so update re-reads this commit (and anything new).
  cmdUpdate(root, ["--quiet"]);
  console.log(`ai-codekeep: attested ${short}${existing ? ", replacing the previous note" : ""}.`);
}

// git doesn't push or fetch notes unless asked. `hook install` makes it
// automatic (a pre-push hook and a fetch refspec); these commands do the same
// by hand, and the pre-push hook calls `notes push` itself.

function namedRemotes(root) {
  try {
    return git(["remote"], root).split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

function fetchNotes(root, remote) {
  if (!namedRemotes(root).includes(remote)) return false;
  try {
    git(["fetch", "--quiet", remote, `+${OWN_NOTES_REF}:${remoteNotesRef(remote)}`], root);
    return true;
  } catch {
    return false; // the remote has no attest notes yet
  }
}

function cmdNotes(root, args) {
  const quiet = args.includes("--quiet");
  const [action, remote = "origin"] = args.filter((a) => !a.startsWith("--"));
  const say = (message) => {
    if (!quiet) console.log(message);
  };

  if (action === "push") {
    if (!notesIndex(OWN_NOTES, root).size) {
      say("ai-codekeep: no attest notes to push.");
      return;
    }
    // Stops our own pre-push hook from running again for the notes push.
    process.env.AI_CODEKEEP_PUSHING = "1";
    // Merge in whatever the remote has first, so a teammate's notes don't
    // make the push fail. Notes from both sides are kept; if both changed the
    // note on the same commit, the local one wins.
    if (fetchNotes(root, remote)) {
      try {
        git(["notes", `--ref=${OWN_NOTES}`, "merge", "--quiet", "-s", "ours", remoteNotesRef(remote)], root);
      } catch {
        // nothing to merge
      }
    }
    try {
      git(["push", "--quiet", remote, OWN_NOTES_REF], root);
    } catch {
      const message = `couldn't push attest notes to "${remote}". Check that the remote exists and that you can push to it.`;
      if (quiet) {
        console.error(`ai-codekeep: ${message} Your commits are pushed as usual.`);
        return;
      }
      fail(message);
    }
    say(`ai-codekeep: pushed attest notes to ${remote}.`);
    return;
  }

  if (action === "pull") {
    if (!fetchNotes(root, remote)) {
      fail(`nothing to pull: "${remote}" has no attest notes yet, or can't be reached.`);
    }
    keepNotesThroughRewrites(root);
    say(`ai-codekeep: pulled attest notes from ${remote}.`);
    const cfg = loadJSON(paths(root).config, null);
    if (cfg && cfg.mode !== "off" && existsSync(paths(root).ledger)) cmdUpdate(root, quiet ? ["--quiet"] : []);
    return;
  }

  fail("usage: notes <push|pull> [remote]");
}

function flag(args, name) {
  const idx = args.indexOf(name);
  return idx === -1 ? null : args[idx + 1];
}

const COMMANDS = {
  update: cmdUpdate,
  report: cmdReport,
  mode: cmdMode,
  "ask-for-message": cmdAskForMessage,
  infer: cmdInfer,
  ignore: cmdIgnore,
  attest: cmdAttest,
  calibrate: cmdCalibrate,
  notes: cmdNotes,
  status: cmdStatus,
  hook: cmdHook,
  export: cmdExport,
};

function main() {
  const [, , sub, ...rest] = process.argv;
  if (sub === "--version" || sub === "-v") {
    console.log(VERSION);
    return;
  }
  if (!COMMANDS[sub]) {
    console.log(`ai-codekeep ${VERSION}`);
    console.log("usage: ai-codekeep <command> [options]");
    console.log("  status");
    console.log("  mode [off|minimal|standard|verbose|audit]");
    console.log("  ask-for-message [on|off]");
    console.log("  infer [on|off|list|add <regex>|remove <regex>]   count Assisted-by / AI co-author / agent-authored commits");
    console.log("  attest <commit> [--ai N] [--file PATH=N ...] [--class C] [--incident] [--reason TEXT] [--model ID] [--force] [--show]");
    console.log("  notes <push|pull> [remote]   share attest notes (git doesn't by default)");
    console.log("  update [--range A..B | --commit SHA | --rebuild]");
    console.log("  report [--json] [--top N] [--range A..B]   --range: what a branch changed (merge summary)");
    console.log("  hook [install|uninstall|status]   post-commit hook, works with any agent");
    console.log("  calibrate [--horizon DAYS] [--step DAYS] [--json]   check how well the risk score predicts fixes");
    console.log("  ignore [list|add <glob>|remove <glob>|reset]   files left out of risk ranking");
    console.log("  export --agent-trace [--range A..B]   Agent Trace JSON Lines on stdout");
    process.exit(sub && sub !== "help" && sub !== "--help" && sub !== "-h" ? 1 : 0);
  }
  COMMANDS[sub](repoRoot(), rest);
}

main();
