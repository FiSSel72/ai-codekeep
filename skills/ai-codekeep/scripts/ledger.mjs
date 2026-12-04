#!/usr/bin/env node
// ai-codekeep ledger engine — no runtime dependencies beyond Node + git.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "0.2.0";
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
// line. Only these two trailer lines are ever written or read — everything
// else about a commit's provenance belongs in ledger.json, not the message.
function parseTrailers(message) {
  const fields = {};
  let reason = null;
  for (const line of message.split("\n")) {
    const match = line.match(/^([A-Za-z-]+):\s*(.+)$/);
    if (!match) continue;
    if (match[1] === LEDGER_TRAILER) {
      for (const part of match[2].split(";")) {
        const eq = part.indexOf("=");
        if (eq === -1) continue;
        fields[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
      }
    } else if (match[1] === REASON_TRAILER) {
      reason = match[2].trim();
    }
  }
  return { fields, reason };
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

function getCommitInfo(sha, root) {
  const raw = git(["show", "--numstat", "--format=%H %at%n%B%x00", sha], root);
  const firstNewline = raw.indexOf("\n");
  const [head, atStr] = raw.slice(0, firstNewline).split(" ");
  const rest = raw.slice(firstNewline + 1);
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
      files.push({ path: m[3], added, deleted, total: added + deleted });
    }
  }
  return { sha: head, timestamp: parseInt(atStr, 10), message, files };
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

function emptyEntry() {
  return {
    ai_share: 0,
    last_touched_by: null,
    last_ai_commit_at: null,
    confidence: "unknown",
    total_lines_seen: 0,
    fix_count: 0,
    revert_count: 0,
    incident_count: 0,
    risk_score: 0,
    history: [],
  };
}

function updateEntryRiskScore(entry) {
  const churnNorm = Math.min(1, entry.total_lines_seen / 200);
  const fixRateNorm = Math.min(1, entry.fix_count / 5);
  entry.risk_score = Math.round(entry.ai_share * churnNorm * fixRateNorm * 100) / 100;
}

function cmdUpdate(root, args) {
  const { dir, ledger, config, state: statePath } = paths(root);
  const rangeArg = flag(args, "--range");
  const commitArg = flag(args, "--commit");
  // --rebuild discards the local cache and re-derives everything from the
  // current branch's history — the escape hatch after heavy rebases or when
  // stats from since-abandoned branches have accumulated in the cache.
  const rebuild = args.includes("--rebuild");
  const state = rebuild ? {} : loadJSON(statePath, {});
  // Every commit ever ingested, so update is idempotent no matter how it's
  // triggered — the post-commit hook and an agent both running
  // `update --commit HEAD` on the same commit must not double-count it.
  const processed = new Set(state.processed || []);
  const candidates = commitList(root, rangeArg, commitArg, state);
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
  const data = rebuild ? {} : loadJSON(ledger, {});

  for (const sha of shas) {
    const info = getCommitInfo(sha, root);
    const { fields, reason } = parseTrailers(info.message);
    const notes =
      readNotes(sha, "ai", root) || readNotes(sha, "whogitit", root);
    const trailerShare = fields.ai != null ? parseFloat(fields.ai) / 100 : null;
    const changeClass = fields.class || null;
    const incidentLinked = fields.incident === "true";

    for (const f of info.files) {
      if (f.total === 0) continue;
      // Never track ai-codekeep's own files — the tool measuring its own
      // config would put meta-noise in every report and make ledgers
      // diverge between clones based on when the enable-commit landed.
      if (isOwnFile(f.path)) continue;
      const entry = data[f.path] || emptyEntry();

      const noteShare = notesFileShare(notes, f.path);
      const commitFileShare = noteShare ?? trailerShare;
      const confidence = noteShare != null ? "notes" : trailerShare != null ? "self-attested" : "unknown";

      if (commitFileShare != null) {
        const priorLines = entry.total_lines_seen;
        entry.ai_share =
          priorLines + f.total === 0
            ? commitFileShare
            : (entry.ai_share * priorLines + commitFileShare * f.total) /
              (priorLines + f.total);
        entry.last_touched_by = commitFileShare >= 0.5 ? "ai" : "human";
        entry.confidence = confidence;
        if (entry.last_touched_by === "ai") entry.last_ai_commit_at = info.timestamp;
      } else {
        // No ai= field in the trailer and no notes data for this commit:
        // no attribution evidence for it specifically, so it's treated as
        // a plain human commit — never left inheriting whatever the file's
        // previous owner was, which would silently misattribute an
        // untracked human commit to AI.
        entry.last_touched_by = "human";
      }
      entry.total_lines_seen += f.total;

      if (changeClass) {
        if (changeClass.startsWith("bugfix")) entry.fix_count += 1;
        if (changeClass === "revert") entry.revert_count += 1;
      }
      if (incidentLinked) entry.incident_count += 1;

      entry.history.push({
        commit: sha.slice(0, 7),
        reason,
        class: changeClass,
        author: entry.last_touched_by,
        incident: incidentLinked,
      });

      updateEntryRiskScore(entry);
      data[f.path] = entry;
    }
    processed.add(sha);
  }

  ensureLocalIgnores(dir);
  saveJSON(ledger, data);
  if (!existsSync(config)) saveJSON(config, { mode: "standard" });
  // Only a bare update (a full catch-up to HEAD) may advance last_processed.
  // A targeted --commit/--range run only looked at the commits it was given,
  // so letting it jump last_processed to HEAD would make the next bare
  // update silently skip everything in between.
  const newState = { ...state, processed: [...processed] };
  if (!rangeArg && !commitArg) {
    newState.last_processed = git(["rev-parse", "HEAD"], root);
  }
  saveJSON(statePath, newState);
  console.log(
    `ai-codekeep: updated ledger for ${shas.length} commit(s)` +
      (skipped ? ` (${skipped} already processed, skipped)` : "") +
      `, ${Object.keys(data).length} file(s) tracked.`
  );
}

function cmdReport(root, args) {
  const { ledger } = paths(root);
  const data = loadJSON(ledger, {});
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

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          project_ai_share: projectAiShare,
          hotspot_count: hotspots.length,
          unreviewed_ai_debt: unreviewed.length,
          unreviewed_ai_debt_oldest_days: oldestUnreviewedDays,
          incident_rate_by_attribution: incidentRate,
          files: files.slice(0, topN),
        },
        null,
        2
      )
    );
    return;
  }

  console.log(`Project AI share: ${(projectAiShare * 100).toFixed(1)}%`);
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
  console.log("");
  console.log("Top files by risk score:");
  for (const f of files.slice(0, topN)) {
    const staleNote = f.days_since_ai_touch != null ? `, untouched ${f.days_since_ai_touch}d` : "";
    console.log(
      `  ${f.risk_score.toFixed(2)}  ${f.file}  (ai ${(f.ai_share * 100).toFixed(0)}%, fixes ${f.fix_count}, last touched by ${f.last_touched_by}${staleNote})`
    );
  }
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

function cmdStatus(root) {
  const { ledger, config } = paths(root);
  const cfg = loadJSON(config, { mode: "off" });
  const data = loadJSON(ledger, {});
  console.log(`mode: ${cfg.mode}`);
  console.log(`ask-for-message: ${cfg.ask_for_commit_message ? "on" : "off"}`);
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
    console.log(`ai-codekeep: post-commit hook is ${installed ? "installed" : "not installed"} (${hookPath}).`);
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
  const block = `${HOOK_START}\nnode "${self}" update --commit HEAD >/dev/null 2>&1 || true\n${HOOK_END}\n`;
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
      current = line.startsWith("+++ b/") ? line.slice(6) : null;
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

  for (const sha of shas) {
    const info = getCommitInfo(sha, root);
    const { fields, reason } = parseTrailers(info.message);
    const notes = readNotes(sha, "ai", root) || readNotes(sha, "whogitit", root);
    const trailerShare = fields.ai != null ? parseFloat(fields.ai) / 100 : null;

    const files = [];
    for (const [filePath, ranges] of addedRanges(sha, root)) {
      if (isOwnFile(filePath)) continue;
      const share = notesFileShare(notes, filePath) ?? trailerShare;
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
    console.log("  update [--range A..B | --commit SHA | --rebuild]");
    console.log("  report [--json] [--top N]");
    console.log("  hook [install|uninstall|status]   post-commit hook, works with any agent");
    console.log("  export --agent-trace [--range A..B]   Agent Trace JSON Lines on stdout");
    process.exit(sub && sub !== "help" && sub !== "--help" && sub !== "-h" ? 1 : 0);
  }
  COMMANDS[sub](repoRoot(), rest);
}

main();
