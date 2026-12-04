#!/usr/bin/env node
// ai-codekeep ledger engine — no runtime dependencies beyond Node + git.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "0.3.0";
const MODES = ["off", "minimal", "standard", "verbose", "audit"];
// Single compact trailer: the durable record that travels with each commit.
// .ai-codekeep/ledger.json is only a local cache derived from these.
const LEDGER_TRAILER = "Ai-Codekeep-Ledger";
const REASON_TRAILER = "Change-Reason";
const HOTSPOT_THRESHOLD = 0.3;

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

// ledger.json and state.json are derived local caches — deterministically
// rebuildable from commit history, so committing them would only create
// merge conflicts between clones that ran `update` at different times.
// config.json (and this .gitignore) stay tracked so the team shares them.
function ensureLocalIgnores(dir) {
  const ignorePath = path.join(dir, ".gitignore");
  if (existsSync(ignorePath)) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    ignorePath,
    "# Derived local caches — rebuilt from commit history, never commit these.\nledger.json\nstate.json\n",
    "utf8"
  );
}

// Parses the compact `Ai-Codekeep-Ledger: ai=82;class=bugfix;incident=false`
// trailer into a flat field map, plus the separate free-text Change-Reason
// line. Those two are the only trailers ai-codekeep ever writes. It also
// collects the AI-disclosure trailers other tools write, which are only
// used when inference is enabled.
function parseTrailers(message) {
  const fields = {};
  let reason = null;
  const assistedBy = [];
  const coAuthors = [];
  for (const line of message.split("\n")) {
    const match = line.match(/^([A-Za-z-]+):\s*(.+)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (match[1] === LEDGER_TRAILER) {
      for (const part of value.split(";")) {
        const eq = part.indexOf("=");
        if (eq === -1) continue;
        fields[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
      }
    } else if (match[1] === REASON_TRAILER) {
      reason = value;
    } else if (key === "assisted-by") {
      assistedBy.push(value);
    } else if (key === "co-authored-by" || key === "generated-by") {
      coAuthors.push(value);
    }
  }
  return { fields, reason, assistedBy, coAuthors };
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
    console.error("ai-codekeep: could not read assets/ai-identities.json — using only custom patterns.");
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
// warning — a single NaN would otherwise poison a file's rolling share forever.
function parseShare(value, sha) {
  if (value == null) return null;
  const n = Number(String(value).replace(/%$/, ""));
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    console.error(`ai-codekeep: ignoring invalid ai=${JSON.stringify(value)} in ${sha.slice(0, 7)} (expected 0-100).`);
    return null;
  }
  return n / 100;
}

// Everything about one commit's attribution, shared by update and export so
// the two can never disagree.
function commitAttribution(sha, info, matchers, root) {
  const trailers = parseTrailers(info.message);
  const trailerShare = parseShare(trailers.fields.ai, sha);
  return {
    fields: trailers.fields,
    reason: trailers.reason,
    notes: readNotes(sha, "ai", root) || readNotes(sha, "whogitit", root),
    trailerShare,
    // An explicit ai= attestation always wins over anything inferred.
    inferred: trailerShare == null ? inferAttribution(info, trailers, matchers) : null,
  };
}

// Precedence: line-level notes > explicit ai= trailer > inferred > nothing.
function fileAttribution(commit, filePath) {
  const noteShare = notesFileShare(commit.notes, filePath);
  if (noteShare != null) return { share: noteShare, source: "notes", confidence: "notes" };
  if (commit.trailerShare != null) return { share: commit.trailerShare, source: "trailer", confidence: "self-attested" };
  if (commit.inferred) return { share: commit.inferred.share, source: commit.inferred.source, confidence: "inferred" };
  return { share: null, source: null, confidence: "unknown" };
}

function readNotes(sha, ref, root) {
  try {
    const raw = git(["notes", `--ref=${ref}`, "show", sha], root);
    try {
      return JSON.parse(raw);
    } catch {
      return { raw };
    }
  } catch {
    return null;
  }
}

// Best-effort interop: git-ai / whogitit both publish per-line stats under
// their own notes refs. We don't assume a fixed schema — if a note exposes
// an aiShare-like field for a file, prefer it over our own trailer heuristic.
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

// --numstat shows a rename as "old => new" or "dir/{old => new}/file";
// the ledger tracks the file under its new path.
function renamedPath(p) {
  if (!p.includes(" => ")) return p;
  const braced = p.replace(/\{([^{}]*) => ([^{}]*)\}/, "$2");
  if (braced !== p) return braced.replace(/\/{2,}/g, "/").replace(/^\//, "");
  return p.split(" => ")[1];
}

function getCommitInfo(sha, root) {
  const raw = git(
    ["-c", "core.quotePath=false", "show", "--numstat", "--format=%H %at %ct%n%an <%ae>%n%B%x00", sha],
    root
  );
  const firstNewline = raw.indexOf("\n");
  const [head, atStr, ctStr] = raw.slice(0, firstNewline).split(" ");
  const secondNewline = raw.indexOf("\n", firstNewline + 1);
  const author = raw.slice(firstNewline + 1, secondNewline);
  const rest = raw.slice(secondNewline + 1);
  const sepIndex = rest.indexOf("\x00");
  const message = rest.slice(0, sepIndex).trim();
  const numstatBlock = rest.slice(sepIndex + 1).trim();
  const files = [];
  if (numstatBlock) {
    for (const line of numstatBlock.split("\n")) {
      const m = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
      if (!m) continue;
      const added = m[1] === "-" ? 0 : parseInt(m[1], 10);
      const deleted = m[2] === "-" ? 0 : parseInt(m[2], 10);
      files.push({ path: renamedPath(m[3]), added, deleted, total: added + deleted });
    }
  }
  return {
    sha: head,
    timestamp: parseInt(atStr, 10), // author date: when the change was written
    committedAt: parseInt(ctStr, 10), // committer date: follows rebases, used for ordering
    author,
    message,
    files,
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
      // The commit we resumed from no longer exists — a rebase, amend, or
      // squash rewrote it away. Rescanning the full history is safe because
      // cmdUpdate dedups against the processed set, so surviving commits
      // won't be double-counted.
      console.error(
        "ai-codekeep: previously-processed commit not found (history may have been rewritten) — rescanning full history."
      );
    }
  }
  const out = git(["log", "--format=%H", "--reverse"], root);
  return out ? out.split("\n") : [];
}

// Bump when the cache layout changes; an older cache is rebuilt automatically.
const CACHE_SCHEMA = 2;

const CONFIDENCE_BY_SOURCE = {
  notes: "notes",
  trailer: "self-attested",
  "agent-author": "inferred",
  "assisted-by": "inferred",
  "co-authored-by": "inferred",
};

// Every per-file number is a pure function of the file's history entries,
// recomputed from scratch after each update. That makes the ledger identical
// no matter what order commits were ingested in — a hook processing today's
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
    risk_score: 0,
    history,
  };
  const churnNorm = Math.min(1, entry.total_lines_seen / 200);
  const fixRateNorm = Math.min(1, entry.fix_count / 5);
  entry.risk_score = Math.round(entry.ai_share * churnNorm * fixRateNorm * 100) / 100;
  return entry;
}

function cmdUpdate(root, args) {
  const { dir, ledger, config, state: statePath } = paths(root);
  const rangeArg = flag(args, "--range");
  const commitArg = flag(args, "--commit");
  // --rebuild discards the local cache and re-derives everything from the
  // current branch's history — the escape hatch after heavy rebases or when
  // stats from since-abandoned branches have accumulated in the cache.
  const rebuild = args.includes("--rebuild");
  // Opt-in and `off` are promises: a repo that never enabled tracking, or
  // turned it off, gets no files and no recorded data — even if a hook from
  // an earlier install is still firing. Exit 0 so hooks stay quiet.
  const cfg = loadJSON(config, null);
  if (!cfg) {
    console.log('ai-codekeep: tracking is not enabled in this repo — run "mode standard" to enable it.');
    return;
  }
  if (cfg.mode === "off") {
    console.log("ai-codekeep: mode is off — nothing recorded.");
    return;
  }
  const saved = loadJSON(statePath, {});
  // A cache written by an older version has a different layout: rebuild it.
  const fresh = rebuild || saved.schema !== CACHE_SCHEMA;
  const state = fresh ? {} : saved;
  // Every commit ever ingested, so update is idempotent no matter how it's
  // triggered — the post-commit hook and an agent both running
  // `update --commit HEAD` on the same commit must not double-count it.
  const processed = new Set(state.processed || []);
  // A fresh cache must cover the whole history, even if this run was only
  // asked about one commit — otherwise it would shrink to that one commit.
  const targeted = !fresh && (rangeArg || commitArg);
  const candidates = commitList(root, fresh ? null : rangeArg, fresh ? null : commitArg, state);
  const shas = candidates.filter((sha) => !processed.has(sha));
  const skipped = candidates.length - shas.length;
  if (shas.length === 0) {
    console.log(
      skipped
        ? `ai-codekeep: nothing to do — ${skipped} commit(s) already in the ledger.`
        : "ai-codekeep: no commits to process."
    );
    return;
  }
  const data = fresh ? {} : loadJSON(ledger, {});
  const matchers = identityMatchers(cfg);
  const touched = new Set();

  for (const sha of shas) {
    const info = getCommitInfo(sha, root);
    const commit = commitAttribution(sha, info, matchers, root);
    const { fields, reason } = commit;

    for (const f of info.files) {
      if (f.total === 0) continue;
      // Never track ai-codekeep's own files — the tool measuring its own
      // config would put meta-noise in every report and make ledgers
      // diverge between clones based on when the enable-commit landed.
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
      });
      touched.add(f.path);
    }
    processed.add(sha);
  }
  for (const file of touched) data[file] = recomputeEntry(data[file].history);

  ensureLocalIgnores(dir);
  saveJSON(ledger, data);
  // Only a full catch-up to HEAD may advance last_processed. A targeted
  // --commit/--range run only looked at the commits it was given, so letting
  // it jump last_processed to HEAD would make the next bare update silently
  // skip everything in between.
  const newState = { ...state, schema: CACHE_SCHEMA, processed: [...processed] };
  if (!targeted) {
    newState.last_processed = git(["rev-parse", "HEAD"], root);
  }
  saveJSON(statePath, newState);
  console.log(
    `ai-codekeep: updated ledger for ${shas.length} commit(s)` +
      (skipped ? ` (${skipped} already processed, skipped)` : "") +
      `, ${Object.keys(data).length} file(s) tracked.`
  );
}

// What a range of commits (typically a branch: base..head) did to the
// codebase — the merge summary. Because every ledger field is a pure function
// of history, "before" is exact: the same file recomputed without the range.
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
  const newHotspots = [];
  const worsened = [];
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
    const before = recomputeEntry(entry.history.filter((h) => !inRange.has(h.commit))).risk_score;
    const after = entry.risk_score;
    if (after < HOTSPOT_THRESHOLD) continue;
    if (before < HOTSPOT_THRESHOLD) newHotspots.push({ file, before, after });
    else if (after > before) worsened.push({ file, before, after });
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
  if (notIngested) console.log(`  ${notIngested} commit(s) not in the ledger yet — run "update" first for a complete summary.`);
  console.log(`AI share of changes in range: ${(summary.ai_share_of_changes * 100).toFixed(1)}%`);
  console.log(`Fixes in range: ${summary.fixes} (of AI-authored code: ${summary.fixes_of_ai_code})`);
  const show = (label, list) => {
    console.log(`${label}: ${list.length ? "" : "none"}`);
    for (const h of list) console.log(`  ${h.file}  (risk ${h.before.toFixed(2)} → ${h.after.toFixed(2)})`);
  };
  show("New hotspots", newHotspots);
  show("Worsened hotspots", worsened);
}

function cmdReport(root, args) {
  const { ledger, config } = paths(root);
  if (!existsSync(ledger)) {
    console.log(
      existsSync(config)
        ? 'ai-codekeep: no ledger yet — run "update" first.'
        : 'ai-codekeep: tracking is not enabled in this repo — run "mode standard" to enable it.'
    );
    return;
  }
  const data = loadJSON(ledger, {});
  const range = flag(args, "--range");
  if (range) return reportRange(root, data, range, args.includes("--json"));
  const files = Object.entries(data).map(([file, e]) => ({ file, ...e }));
  files.sort((a, b) => b.risk_score - a.risk_score);

  const topN = parseInt(flag(args, "--top") || "10", 10);
  const asJson = args.includes("--json");

  const totalLines = files.reduce((s, f) => s + f.total_lines_seen, 0);
  const weightedAi = files.reduce((s, f) => s + f.ai_share * f.total_lines_seen, 0);
  const projectAiShare = totalLines ? weightedAi / totalLines : 0;
  const hotspots = files.filter((f) => f.risk_score >= HOTSPOT_THRESHOLD);
  const unreviewed = files.filter((f) => f.last_touched_by === "ai" && f.history.every((h) => h.author === "ai"));

  // Feedback-loop latency: how long AI-authored code has sat since the
  // most recent AI commit touched it, in whole days. Only meaningful for
  // files currently owned by AI (last_touched_by === "ai") — once a human
  // has touched a file since, its provenance moved on and this resets.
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
  // once at least one commit has actually been marked Incident-Linked —
  // otherwise it's silently omitted rather than shown as a misleading 0%.
  const commitsByAuthor = { ai: 0, human: 0 };
  const incidentsByAuthor = { ai: 0, human: 0 };
  for (const f of files) {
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

  // How much of the picture rests on inference rather than attestation —
  // reported so nobody mistakes assumed shares for measured ones.
  const inferredCommits = new Set();
  for (const f of files) {
    for (const h of f.history) if (INFERRED_SOURCES.has(h.source)) inferredCommits.add(h.commit);
  }

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          project_ai_share: projectAiShare,
          hotspot_count: hotspots.length,
          unreviewed_ai_debt: unreviewed.length,
          unreviewed_ai_debt_oldest_days: oldestUnreviewedDays,
          incident_rate_by_attribution: incidentRate,
          inferred_commits: inferredCommits.size,
          files: files.slice(0, topN),
        },
        null,
        2
      )
    );
    return;
  }

  console.log(`Hotspots (risk >= ${HOTSPOT_THRESHOLD}): ${hotspots.length}`);
  console.log(
    `Unreviewed AI debt (never touched by a human): ${unreviewed.length}` +
      (oldestUnreviewedDays != null ? `, oldest ${oldestUnreviewedDays}d untouched` : "")
  );
  if (incidentRate) {
    console.log(
      `Incident rate — AI-authored: ${(incidentRate.ai * 100).toFixed(1)}%, human-authored: ${(incidentRate.human * 100).toFixed(1)}% (of each group's commits)`
    );
  }
  if (inferredCommits.size) {
    console.log(
      `Inferred from other tools' AI disclosures: ${inferredCommits.size} commit(s) — shares assumed, not attested`
    );
  }
  console.log("");
  console.log("Top files by risk score:");
  for (const f of files.slice(0, topN)) {
    const staleNote = f.days_since_ai_touch != null ? `, untouched ${f.days_since_ai_touch}d` : "";
    console.log(
      `  ${f.risk_score.toFixed(2)}  ${f.file}  (ai ${(f.ai_share * 100).toFixed(0)}%, fixes ${f.fix_count}, last touched by ${f.last_touched_by}${staleNote})`
    );
  }
  // Deliberately last: the aggregate is the least actionable number here.
  console.log("");
  console.log(`Project AI share: ${(projectAiShare * 100).toFixed(1)}%`);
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
  // The ledger is a cache derived from history, so after anything that
  // changes how history is read, re-derive it — otherwise the toggle would
  // only affect future commits and the report would quietly mix both rules.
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
      console.error('ai-codekeep: tracking is not enabled in this repo — run "mode standard" first.');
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

function cmdStatus(root) {
  const { ledger, config } = paths(root);
  const cfg = loadJSON(config, { mode: "off" });
  const data = loadJSON(ledger, {});
  console.log(`mode: ${cfg.mode}`);
  console.log(`ask-for-message: ${cfg.ask_for_commit_message ? "on" : "off"}`);
  console.log(`infer from other AI disclosures: ${cfg.infer_ai_identities ? "on" : "off"}`);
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

function cmdHook(root, args) {
  const action = args[0] || "status";
  // --git-path honours core.hooksPath, so we land wherever this repo's hooks
  // actually run from.
  const hooksDir = path.resolve(root, git(["rev-parse", "--git-path", "hooks"], root));
  const hookPath = path.join(hooksDir, "post-commit");
  const current = existsSync(hookPath) ? readFileSync(hookPath, "utf8") : "";
  const installed = current.includes(HOOK_START);

  if (action === "status") {
    if (!installed) {
      console.log(`ai-codekeep: post-commit hook is not installed (${hookPath}).`);
      return;
    }
    // Plugin and skill updates can move the installed script; a hook still
    // pointing at the old path is installed but does nothing.
    const target = current.match(/node "([^"]+)" update/)?.[1];
    const ok = target && existsSync(target);
    console.log(
      `ai-codekeep: post-commit hook is installed (${hookPath})` +
        (ok ? "." : ` but its target is missing (${target}) — run "hook install" again.`)
    );
    return;
  }
  if (action === "uninstall") {
    if (!installed) {
      console.log("ai-codekeep: no ai-codekeep hook to remove.");
      return;
    }
    const rest = stripHookBlock(current);
    if (rest.replace(/^#!.*$/m, "").trim() === "") rmSync(hookPath);
    else writeFileSync(hookPath, rest, "utf8");
    console.log(`ai-codekeep: hook removed from ${hookPath}.`);
    return;
  }
  if (action !== "install") {
    console.error("ai-codekeep: usage: hook <install|uninstall|status>");
    process.exit(1);
  }
  if (!existsSync(paths(root).config)) {
    console.error('ai-codekeep: tracking is not enabled in this repo — run "mode standard" first.');
    process.exit(1);
  }
  // Forward slashes work for node on every platform, and keep the path free
  // of backslash escapes inside the sh script.
  const self = fileURLToPath(import.meta.url).replace(/\\/g, "/");
  // Never fail the commit, but never fail silently either: if node isn't on
  // the hook's PATH (some GUI git clients) or a plugin update moved the
  // script, say so on stderr where the committer will see it.
  const block = [
    HOOK_START,
    `if command -v node >/dev/null 2>&1 && [ -f "${self}" ]; then`,
    `  node "${self}" update --commit HEAD >/dev/null 2>&1 || true`,
    "else",
    `  echo "ai-codekeep: hook skipped (node not found, or ${self} moved) — run 'hook install' again." >&2`,
    "fi",
    HOOK_END,
    "",
  ].join("\n");
  const base = installed ? stripHookBlock(current) : current;
  const header = base.trim() === "" ? "#!/bin/sh\n" : base.endsWith("\n") ? base : base + "\n";
  mkdirSync(hooksDir, { recursive: true });
  writeFileSync(hookPath, header + block, "utf8");
  try {
    chmodSync(hookPath, 0o755);
  } catch {
    // Windows has no exec bit; Git for Windows runs hooks via sh regardless.
  }
  console.log(`ai-codekeep: post-commit hook ${installed ? "updated" : "installed"} at ${hookPath}.`);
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

function addedRanges(sha, root) {
  // With --unified=0 each hunk header's "+start,count" is precisely the block
  // of lines this commit added, numbered against the commit's own revision.
  // Merge commits show combined "@@@" hunks, which this deliberately skips.
  const raw = git(
    ["-c", "core.quotePath=false", "show", "--unified=0", "--no-color", "--no-ext-diff", "--format=", sha],
    root
  );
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
  // Agent Trace has an explicit "unknown" — a commit with no attestation is
  // exported as unknown rather than guessed to be human.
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
  const matchers = identityMatchers(loadJSON(paths(root).config, {}));

  for (const sha of shas) {
    const info = getCommitInfo(sha, root);
    const commit = commitAttribution(sha, info, matchers, root);
    const { fields, reason, inferred } = commit;

    const files = [];
    for (const [filePath, ranges] of addedRanges(sha, root)) {
      if (isOwnFile(filePath)) continue;
      const { share } = fileAttribution(commit, filePath);
      files.push({ path: filePath, conversations: [{ contributor: contributorFor(share, fields.model), ranges }] });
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
    if (inferred) {
      extra.inferred_from = inferred.source;
      extra.inferred_via = inferred.via;
    }
    if (Object.keys(extra).length) record.metadata = { "ai-codekeep": extra };
    process.stdout.write(JSON.stringify(record) + "\n");
  }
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
    console.log("  update [--range A..B | --commit SHA | --rebuild]");
    console.log("  report [--json] [--top N] [--range A..B]   --range: what a branch changed (merge summary)");
    console.log("  hook [install|uninstall|status]   post-commit hook, works with any agent");
    console.log("  export --agent-trace [--range A..B]   Agent Trace JSON Lines on stdout");
    process.exit(sub && sub !== "help" && sub !== "--help" && sub !== "-h" ? 1 : 0);
  }
  COMMANDS[sub](repoRoot(), rest);
}

main();
