// End-to-end tests: every test drives the real CLI against a throwaway git
// repository in the OS temp directory. No dependencies, just node:test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHIM = path.join(ROOT, "bin", "ai-codekeep");
const SKILL = path.join(ROOT, "skills", "ai-codekeep");

function run(cwd, cmd, args, env = {}) {
  return execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
  }).trim();
}
const git = (cwd, ...args) => run(cwd, "git", args);
const cli = (cwd, ...args) => run(cwd, "node", [SHIM, ...args]);

function makeRepo(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "ai-codekeep-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "alice@example.com");
  git(dir, "config", "user.name", "Alice");
  git(dir, "config", "core.autocrlf", "false");
  git(dir, "config", "commit.gpgsign", "false");
  return dir;
}

function commit(dir, file, content, message, { append = false, author, daysAgo } = {}) {
  const full = path.join(dir, file);
  mkdirSync(path.dirname(full), { recursive: true });
  if (append) appendFileSync(full, content);
  else writeFileSync(full, content);
  git(dir, "add", "--", file);
  const env = {};
  if (author) {
    env.GIT_AUTHOR_NAME = author.split(" <")[0];
    env.GIT_AUTHOR_EMAIL = author.split(" <")[1].slice(0, -1);
  }
  if (daysAgo != null) {
    env.GIT_AUTHOR_DATE = env.GIT_COMMITTER_DATE = new Date(Date.now() - daysAgo * 86400e3).toISOString();
  }
  run(dir, "git", ["commit", "-q", "-m", message], env);
}

const ledger = (dir) => JSON.parse(readFileSync(path.join(dir, ".ai-codekeep", "ledger.json"), "utf8"));
const exportRecords = (dir) =>
  cli(dir, "export", "--agent-trace").split("\n").filter(Boolean).map((l) => JSON.parse(l));

// --- packaging and Agent Skills spec ----------------------------------------

test("SKILL.md frontmatter follows the Agent Skills spec", () => {
  const text = readFileSync(path.join(SKILL, "SKILL.md"), "utf8");
  const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)[1];
  const name = fm.match(/^name: (.+)$/m)[1].trim();
  const description = fm.match(/^description: (.+)$/m)[1].trim();
  assert.equal(name, path.basename(SKILL), "name must match the folder name");
  assert.match(name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.ok(name.length <= 64);
  assert.ok(description.length >= 1 && description.length <= 1024, `description is ${description.length} chars`);
  assert.ok(text.split("\n").length < 500, "SKILL.md should stay under 500 lines");
});

test("every relative link inside the skill resolves inside the skill folder", () => {
  // Installers copy only this folder, so a link out of it is a dead link.
  for (const file of ["SKILL.md", "references/MODES.md", "references/METRICS.md", "references/DATA-MODEL.md"]) {
    const full = path.join(SKILL, file);
    for (const [, target] of readFileSync(full, "utf8").matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      if (/^https?:/.test(target)) continue;
      const resolved = path.resolve(path.dirname(full), target);
      assert.ok(resolved.startsWith(SKILL), `${file} links outside the skill: ${target}`);
      assert.ok(existsSync(resolved), `${file} has a dead link: ${target}`);
    }
  }
});

test("versions agree across package.json, plugin.json, SKILL.md, and the CLI", () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
  const plugin = JSON.parse(readFileSync(path.join(ROOT, ".claude-plugin", "plugin.json"), "utf8")).version;
  const skill = readFileSync(path.join(SKILL, "SKILL.md"), "utf8").match(/version: "([^"]+)"/)[1];
  const cliVersion = run(tmpdir(), "node", [SHIM, "--version"]);
  assert.deepEqual([plugin, skill, cliVersion], [pkg, pkg, pkg]);
});

test("every built-in AI identity pattern is a valid regex", () => {
  const { identities } = JSON.parse(readFileSync(path.join(SKILL, "assets", "ai-identities.json"), "utf8"));
  assert.ok(identities.length >= 20);
  for (const { tool, pattern } of identities) assert.doesNotThrow(() => new RegExp(pattern, "i"), tool);
});

test("usage prints outside a git repository", () => {
  assert.match(run(tmpdir(), "node", [SHIM]), /usage: ai-codekeep/);
});

// --- opt-in, modes, idempotency ---------------------------------------------

test("a repo that never opted in gets no files and no data", (t) => {
  const dir = makeRepo(t);
  commit(dir, "a.js", "a\n", "feat: a\n\nAi-Codekeep-Ledger: ai=100");
  assert.match(cli(dir, "update"), /isn't enabled/);
  assert.ok(!existsSync(path.join(dir, ".ai-codekeep")));
});

test("mode off records nothing, even with the hook installed", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  cli(dir, "hook", "install");
  cli(dir, "mode", "off");
  commit(dir, "a.js", "a\n", "feat: a\n\nAi-Codekeep-Ledger: ai=100");
  assert.match(cli(dir, "update"), /mode is off/);
  assert.ok(!existsSync(path.join(dir, ".ai-codekeep", "ledger.json")));
});

test("update is idempotent and keeps resume state correct", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  commit(dir, "app.js", "a\nb\nc\n", "feat: init\n\nAi-Codekeep-Ledger: ai=90;class=feature");
  // The first run builds the whole cache, even when asked about one commit.
  cli(dir, "update", "--commit", "HEAD");
  assert.equal(ledger(dir)["app.js"].history.length, 1);
  commit(dir, "app.js", "d\n", "fix: one\n\nAi-Codekeep-Ledger: ai=80;class=bugfix-of-ai-code", { append: true });
  commit(dir, "app.js", "e\n", "fix: two\n\nAi-Codekeep-Ledger: ai=80;class=bugfix-of-ai-code", { append: true });
  cli(dir, "update", "--commit", "HEAD");
  cli(dir, "update", "--commit", "HEAD");
  assert.equal(ledger(dir)["app.js"].history.length, 2, "double --commit HEAD must count once");
  cli(dir, "update");
  assert.equal(ledger(dir)["app.js"].fix_count, 2, "bare update backfills the commit --commit skipped");
  const before = JSON.stringify(ledger(dir));
  cli(dir, "update");
  cli(dir, "update", "--rebuild");
  assert.equal(JSON.stringify(ledger(dir)), before, "re-runs and rebuilds are deterministic");
});

test("the ledger is identical however commits were ingested (hook first, older merges)", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  commit(dir, "README.md", "base\n", "chore: base", { daysAgo: 10 });
  cli(dir, "hook", "install"); // from here on, every commit is ingested one at a time
  commit(dir, "app.js", "a\nb\n", "feat: ai\n\nAi-Codekeep-Ledger: ai=100;class=feature", { daysAgo: 5 });
  git(dir, "checkout", "-q", "-b", "feature");
  commit(dir, "lib.js", "x\n", "feat: lib\n\nAi-Codekeep-Ledger: ai=100", { daysAgo: 4 });
  commit(dir, "app.js", "c\n", "fix: ai bug\n\nAi-Codekeep-Ledger: ai=100;class=bugfix-of-ai-code", { append: true, daysAgo: 3 });
  git(dir, "checkout", "-q", "-");
  commit(dir, "other.js", "o\n", "feat: other", { daysAgo: 2 });
  run(dir, "git", ["merge", "-q", "--no-ff", "-m", "merge feature", "feature"]);
  commit(dir, "app.js", "human\n", "refactor: human review", { append: true, daysAgo: 1 });
  cli(dir, "update");
  const incremental = ledger(dir);
  assert.equal(incremental["app.js"].last_touched_by, "human", "the newest commit decides, not the last one ingested");
  assert.equal(incremental["app.js"].fix_count, 1);
  assert.equal(incremental["lib.js"].ai_share, 1, "the merge doesn't re-count the branch's changes as human");
  assert.equal(incremental["app.js"].history.length, 3, "the merge commit adds no history of its own");
  cli(dir, "update", "--rebuild");
  assert.deepEqual(ledger(dir), incremental);
});

test("a cache written by an older version is rebuilt automatically", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  commit(dir, "a.js", "a\n", "feat: a\n\nAi-Codekeep-Ledger: ai=100");
  commit(dir, "a.js", "b\n", "feat: b\n\nAi-Codekeep-Ledger: ai=100", { append: true });
  cli(dir, "update");
  const expected = ledger(dir);
  // Simulate a v0.2 cache: no schema marker, stale contents.
  writeFileSync(path.join(dir, ".ai-codekeep", "state.json"), JSON.stringify({ processed: [] }));
  writeFileSync(path.join(dir, ".ai-codekeep", "ledger.json"), JSON.stringify({ "a.js": { history: [] } }));
  cli(dir, "update", "--commit", "HEAD"); // even a targeted run must rebuild the whole history
  assert.deepEqual(ledger(dir), expected);
});

test("an invalid ai= value is ignored instead of poisoning the file", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  commit(dir, "a.js", "a\n", "feat: a\n\nAi-Codekeep-Ledger: ai=abc;class=feature");
  commit(dir, "b.js", "b\n", "feat: b\n\nAi-Codekeep-Ledger: ai=250");
  cli(dir, "update");
  const L = ledger(dir);
  assert.equal(L["a.js"].ai_share, 0);
  assert.equal(L["a.js"].history[0].class, "feature", "the rest of the trailer still counts");
  assert.equal(L["b.js"].ai_share, 0);
});

test("renamed files are tracked under their new path", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  commit(dir, "src/old.js", "one\ntwo\nthree\nfour\n", "feat: a\n\nAi-Codekeep-Ledger: ai=100");
  git(dir, "mv", "src/old.js", "src/new.js");
  commit(dir, "src/new.js", "five\n", "refactor: rename\n\nAi-Codekeep-Ledger: ai=0", { append: true });
  cli(dir, "update");
  const paths = Object.keys(ledger(dir));
  assert.ok(paths.includes("src/new.js"), paths.join(", "));
  assert.ok(!paths.some((p) => p.includes("=>")), paths.join(", "));
});

test("a squash commit with several trailers combines them instead of keeping the last", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  commit(dir, "a.js", "x\n", [
    "feat: squashed PR (#12)",
    "",
    "* feat: big ai feature",
    "",
    "Ai-Codekeep-Ledger: ai=100;class=feature",
    "Change-Reason: new parser",
    "",
    "* fix: ai bug",
    "",
    "Ai-Codekeep-Ledger: ai=90;class=bugfix-of-ai-code;incident=true",
    "Change-Reason: fix crash",
    "",
    "* docs: typo",
    "",
    "Ai-Codekeep-Ledger: ai=0",
    "Change-Reason: typo",
  ].join("\n"));
  cli(dir, "update");
  const h = ledger(dir)["a.js"].history[0];
  assert.equal(h.share, 0.633, "shares are averaged: (100 + 90 + 0) / 3");
  assert.equal(h.class, "bugfix-of-ai-code", "the most significant class wins");
  assert.equal(h.incident, true, "an incident in any squashed commit counts");
  assert.equal(h.reason, "new parser; fix crash; typo");
});

test("deleted files leave the report but still count towards the incident rate", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  commit(dir, "gone.js", "a\n", "feat: gone\n\nAi-Codekeep-Ledger: ai=100;class=feature", { daysAgo: 3 });
  commit(dir, "gone.js", "b\n", "fix: gone\n\nAi-Codekeep-Ledger: ai=100;class=bugfix-of-ai-code;incident=true", { append: true, daysAgo: 2 });
  commit(dir, "kept.js", "k\nl\n", "feat: kept\n\nAi-Codekeep-Ledger: ai=0", { daysAgo: 2 });
  // Removing lines from a file must not be mistaken for deleting the file.
  commit(dir, "kept.js", "k\n", "refactor: trim kept\n\nAi-Codekeep-Ledger: ai=0", { daysAgo: 2 });
  git(dir, "rm", "-q", "gone.js");
  const yesterday = new Date(Date.now() - 86400e3).toISOString();
  run(dir, "git", ["commit", "-q", "-m", "chore: remove gone.js"], { GIT_AUTHOR_DATE: yesterday, GIT_COMMITTER_DATE: yesterday });
  cli(dir, "update");
  assert.equal(ledger(dir)["gone.js"].deleted, true);
  const json = JSON.parse(cli(dir, "report", "--json"));
  assert.deepEqual(json.files.map((f) => f.file), ["kept.js"], "deleted files are left out");
  assert.equal(json.incident_rate_by_attribution.ai, 1 / 2, "its incident still counts: 1 of 2 AI commits");
  assert.ok(!cli(dir, "report").includes("gone.js"));
  commit(dir, "gone.js", "back\n", "feat: bring it back");
  cli(dir, "update");
  assert.equal(ledger(dir)["gone.js"].deleted, undefined, "re-creating the file brings it back");
});

test("history follows a file through renames, including pure and directory renames", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  cli(dir, "hook", "install"); // ingest commit by commit, like real use
  commit(dir, "a.js", "1\n2\n3\n4\n", "feat: a\n\nAi-Codekeep-Ledger: ai=100;class=feature", { daysAgo: 4 });
  commit(dir, "a.js", "5\n", "fix: a\n\nAi-Codekeep-Ledger: ai=100;class=bugfix-of-ai-code", { append: true, daysAgo: 3 });
  git(dir, "mv", "a.js", "b.js");
  commit(dir, "b.js", "6\n", "refactor: rename and edit", { append: true, daysAgo: 2 });
  mkdirSync(path.join(dir, "lib"));
  git(dir, "mv", "b.js", "lib/b.js");
  run(dir, "git", ["commit", "-q", "-m", "refactor: move into lib"], {
    GIT_AUTHOR_DATE: new Date(Date.now() - 86400e3).toISOString(),
    GIT_COMMITTER_DATE: new Date(Date.now() - 86400e3).toISOString(),
  });
  const L = ledger(dir);
  assert.deepEqual(Object.keys(L).sort(), ["lib/b.js"], "old paths are folded into the current one");
  assert.equal(L["lib/b.js"].history.length, 3, "all edits since a.js was created");
  assert.equal(L["lib/b.js"].fix_count, 1, "the fix made under the old name still counts");
  const incremental = ledger(dir);
  cli(dir, "update", "--rebuild");
  assert.deepEqual(ledger(dir), incremental);
});

test("the local caches stay out of git; config is meant to be committed", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  commit(dir, "a.js", "a\n", "feat: a\n\nAi-Codekeep-Ledger: ai=100");
  cli(dir, "update");
  const status = git(dir, "status", "--porcelain", "-uall");
  assert.ok(!status.includes("ledger.json") && !status.includes("state.json"), status);
  assert.ok(status.includes("config.json"), status);
});

// --- hook ---------------------------------------------------------------------

test("hook install requires opt-in, is idempotent, and coexists with other hooks", (t) => {
  const dir = makeRepo(t);
  assert.throws(() => cli(dir, "hook", "install"), "refuses before opt-in");
  cli(dir, "mode", "standard");
  const hooksDir = path.join(dir, ".git", "hooks");
  mkdirSync(hooksDir, { recursive: true });
  const hookFile = path.join(hooksDir, "post-commit");
  writeFileSync(hookFile, "#!/bin/sh\necho ran > user-hook.flag\n");
  cli(dir, "hook", "install");
  cli(dir, "hook", "install");
  const text = readFileSync(hookFile, "utf8");
  assert.equal(text.split("# >>> ai-codekeep >>>").length, 2, "block present exactly once");
  assert.ok(text.includes("user-hook.flag"));

  commit(dir, "a.js", "a\n", "feat: a\n\nAi-Codekeep-Ledger: ai=100");
  assert.ok(existsSync(path.join(dir, "user-hook.flag")), "the user's own hook still ran");
  assert.equal(ledger(dir)["a.js"].history.length, 1, "the hook ingested the commit");

  cli(dir, "hook", "uninstall");
  const after = readFileSync(hookFile, "utf8");
  assert.ok(!after.includes("ai-codekeep") && after.includes("user-hook.flag"));
});

test("a hook whose target moved warns instead of failing silently", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  cli(dir, "hook", "install");
  const hookFile = path.join(dir, ".git", "hooks", "post-commit");
  const self = readFileSync(hookFile, "utf8").match(/node "([^"]+)" update/)[1];
  writeFileSync(hookFile, readFileSync(hookFile, "utf8").split(self).join("/nonexistent/ledger.mjs"));
  assert.match(cli(dir, "hook", "status"), /file it runs is missing/);
  writeFileSync(path.join(dir, "a.js"), "a\n");
  git(dir, "add", "a.js");
  const result = spawnSync("git", ["commit", "-q", "-m", "feat: a"], { cwd: dir, encoding: "utf8" });
  assert.equal(result.status, 0, "the commit itself must still succeed");
  assert.match(result.stderr, /hook skipped/);
});

// --- report --------------------------------------------------------------------

test("report leads with hotspots and puts the aggregate last", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  commit(dir, "a.js", "a\n", "feat: a\n\nAi-Codekeep-Ledger: ai=100;class=feature");
  commit(dir, "a.js", "b\n", "fix: a\n\nAi-Codekeep-Ledger: ai=50;class=bugfix-of-ai-code;incident=true", { append: true });
  commit(dir, "h.js", "h\n", "fix: h\n\nAi-Codekeep-Ledger: ai=0;class=bugfix;incident=true");
  cli(dir, "update");
  const out = cli(dir, "report");
  assert.ok(out.indexOf("Top files") < out.indexOf("Project AI share"), out);
  assert.match(out, /Incident rate: AI-written 50\.0%, human-written 100\.0%/);
  const json = JSON.parse(cli(dir, "report", "--json"));
  assert.equal(json.incident_rate_by_attribution.ai, 0.5);
  assert.equal(json.inferred_commits, 0);
});

test("report --range summarises what a branch did (the merge summary)", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  const big = Array.from({ length: 200 }, (_, i) => `line${i}`).join("\n") + "\n";
  commit(dir, "app.js", big, "feat: app\n\nAi-Codekeep-Ledger: ai=100;class=feature");
  commit(dir, "stable.js", "s\n", "feat: stable\n\nAi-Codekeep-Ledger: ai=0;class=feature");
  git(dir, "checkout", "-q", "-b", "feature");
  commit(dir, "app.js", "fix1\n", "fix: one\n\nAi-Codekeep-Ledger: ai=100;class=bugfix-of-ai-code", { append: true });
  commit(dir, "app.js", "fix2\n", "fix: two\n\nAi-Codekeep-Ledger: ai=100;class=bugfix-of-ai-code", { append: true });
  cli(dir, "update");
  const json = JSON.parse(cli(dir, "report", "--range", "main..feature", "--json"));
  assert.equal(json.commits, 2);
  assert.equal(json.commits_not_in_ledger, 0);
  assert.equal(json.files_touched, 1, "only files the branch touched");
  assert.equal(json.fixes_of_ai_code, 2);
  assert.equal(json.ai_share_of_changes, 1);
  assert.deepEqual(json.new_hotspots.map((h) => h.file), ["app.js"], "app.js crossed the hotspot threshold on this branch");
  assert.equal(json.new_hotspots[0].before, 0);
  assert.match(cli(dir, "report", "--range", "main..feature"), /New hotspots:\s*\n\s+app\.js/);
});

// --- risk score and calibrate ------------------------------------------------------

test("risk rises for reworked, fixed AI code and stays at zero for settled or human code", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  const lines = (n, tag) => Array.from({ length: n }, (_, i) => `${tag}${i}`).join("\n") + "\n";
  // AI wrote it, then it needed fixes and rework within a few days.
  commit(dir, "churny.js", lines(20, "a"), "feat: churny\n\nAi-Codekeep-Ledger: ai=100;class=feature", { daysAgo: 12 });
  commit(dir, "churny.js", lines(8, "b"), "fix: churny\n\nAi-Codekeep-Ledger: ai=0;class=bugfix-of-ai-code", { append: true, daysAgo: 10 });
  commit(dir, "churny.js", lines(8, "c"), "fix: churny again\n\nAi-Codekeep-Ledger: ai=0;class=bugfix-of-ai-code", { append: true, daysAgo: 8 });
  // AI wrote it in three steps, far apart, and nothing needed fixing.
  commit(dir, "settled.js", lines(5, "d"), "feat: settled\n\nAi-Codekeep-Ledger: ai=100;class=feature", { daysAgo: 200 });
  commit(dir, "settled.js", lines(5, "e"), "feat: settled 2\n\nAi-Codekeep-Ledger: ai=100;class=feature", { append: true, daysAgo: 150 });
  commit(dir, "settled.js", lines(5, "f"), "feat: settled 3\n\nAi-Codekeep-Ledger: ai=100;class=feature", { append: true, daysAgo: 100 });
  // People wrote it and keep fixing it: risky, but not because of AI.
  commit(dir, "human.js", lines(5, "g"), "feat: human\n\nAi-Codekeep-Ledger: ai=0;class=feature", { daysAgo: 12 });
  commit(dir, "human.js", lines(5, "h"), "fix: human\n\nAi-Codekeep-Ledger: ai=0;class=bugfix", { append: true, daysAgo: 10 });
  commit(dir, "human.js", lines(5, "i"), "fix: human 2\n\nAi-Codekeep-Ledger: ai=0;class=bugfix", { append: true, daysAgo: 8 });
  cli(dir, "update");
  const json = JSON.parse(cli(dir, "report", "--json"));
  const by = Object.fromEntries(json.files.map((f) => [f.file, f]));
  assert.ok(by["churny.js"].risk_score > 0.1, `churny risk ${by["churny.js"].risk_score}`);
  assert.ok(by["churny.js"].rework > 0 && by["churny.js"].fix_pressure > 0);
  assert.equal(by["settled.js"].risk_score, 0, "AI code that held up has no risk");
  assert.equal(by["human.js"].risk_score, 0, "fixes to human code aren't an AI risk");
  assert.deepEqual(json.hotspots, ["churny.js"]);
  assert.ok(!("risk_score" in ledger(dir)["churny.js"]), "risk depends on the date, so it isn't cached");
});

test("ignore patterns keep lockfiles and other non-code out of the ranking", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  for (const file of ["app.js", "package-lock.json", "sub/Cargo.lock", "LICENSE", "docs/guide.md", "src/docs/real.js"]) {
    commit(dir, file, "x\n", `feat: ${file}\n\nAi-Codekeep-Ledger: ai=100`);
  }
  cli(dir, "update");
  const shown = () => JSON.parse(cli(dir, "report", "--json")).files.map((f) => f.file).sort();
  assert.deepEqual(shown(), ["app.js", "docs/guide.md", "src/docs/real.js"], "lockfiles and LICENSE are left out by default");
  assert.equal(JSON.parse(cli(dir, "report", "--json")).ignored_files, 3);

  cli(dir, "ignore", "add", "docs/**");
  assert.deepEqual(shown(), ["app.js", "src/docs/real.js"], "a pattern with a slash is anchored at the repo root");
  cli(dir, "ignore", "remove", "LICENSE*");
  assert.ok(shown().includes("LICENSE"));
  assert.match(cli(dir, "ignore", "list"), /docs\/\*\*/);
  cli(dir, "ignore", "reset");
  assert.deepEqual(shown(), ["app.js", "docs/guide.md", "src/docs/real.js"]);
  assert.ok(ledger(dir)["package-lock.json"], "ignored files are still in the ledger");
});

test("old fixes count for less than recent ones", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  const history = (file, fixDaysAgo) => {
    commit(dir, file, "a\n", "feat: x\n\nAi-Codekeep-Ledger: ai=100;class=feature", { daysAgo: fixDaysAgo + 100 });
    commit(dir, file, "b\n", "feat: y\n\nAi-Codekeep-Ledger: ai=100;class=feature", { append: true, daysAgo: fixDaysAgo + 50 });
    commit(dir, file, "c\n", "fix: z\n\nAi-Codekeep-Ledger: ai=100;class=bugfix-of-ai-code", { append: true, daysAgo: fixDaysAgo });
  };
  history("old.js", 400);
  history("recent.js", 5);
  cli(dir, "update");
  const by = Object.fromEntries(JSON.parse(cli(dir, "report", "--json")).files.map((f) => [f.file, f]));
  assert.ok(by["recent.js"].fix_pressure > by["old.js"].fix_pressure, JSON.stringify([by["recent.js"], by["old.js"]].map((f) => f.fix_pressure)));
});

test("calibrate measures whether the score predicts fixes", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  commit(dir, "today.js", "x\n", "feat: today");
  cli(dir, "update");
  assert.match(cli(dir, "calibrate"), /not enough history/);

  // Four AI files that settle down, and one that keeps needing fixes.
  for (const name of ["c1", "c2", "c3", "c4"]) {
    for (const days of [200, 160, 120]) {
      commit(dir, `${name}.js`, `${days}\n`, `feat: ${name}\n\nAi-Codekeep-Ledger: ai=100;class=feature`, { append: true, daysAgo: days });
    }
  }
  commit(dir, "flaky.js", "start\n", "feat: flaky\n\nAi-Codekeep-Ledger: ai=100;class=feature", { daysAgo: 200 });
  for (let days = 190; days >= 10; days -= 10) {
    commit(dir, "flaky.js", `${days}\n`, `fix: flaky ${days}\n\nAi-Codekeep-Ledger: ai=100;class=bugfix-of-ai-code`, { append: true, daysAgo: days });
  }
  cli(dir, "update");
  const result = JSON.parse(cli(dir, "calibrate", "--horizon", "30", "--step", "10", "--json"));
  assert.ok(result.checkpoints > 5, `checkpoints: ${result.checkpoints}`);
  assert.ok(result.current_score.fix_rate > result.baseline_fix_rate, JSON.stringify(result));
  assert.ok(result.current_score.lift > 1);
  assert.match(cli(dir, "calibrate", "--horizon", "30", "--step", "10"), /Lift over the baseline/);
});

// --- attest ----------------------------------------------------------------------

test("attest records per-file shares in a note and updates the ledger at once", (t) => {
  const dir = makeRepo(t);
  assert.throws(() => cli(dir, "attest", "HEAD", "--ai", "100"), "refuses before opt-in");
  cli(dir, "mode", "standard");
  writeFileSync(path.join(dir, "a.js"), "a\nb\n");
  writeFileSync(path.join(dir, "b.js"), "c\nd\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "feat: two files\n\nAi-Codekeep-Ledger: ai=50");
  cli(dir, "update");
  assert.equal(ledger(dir)["a.js"].ai_share, 0.5, "the trailer applies one share to every file");

  cli(dir, "attest", "HEAD", "--file", "a.js=100", "--file", "b.js=0", "--class", "feature", "--reason", "split work");
  const L = ledger(dir);
  assert.deepEqual([L["a.js"].ai_share, L["a.js"].history[0].source, L["a.js"].last_touched_by], [1, "attested", "ai"]);
  assert.deepEqual([L["b.js"].ai_share, L["b.js"].last_touched_by], [0, "human"]);
  assert.equal(L["a.js"].history[0].reason, "split work");
  assert.equal(L["a.js"].confidence, "self-attested");
  assert.equal(JSON.parse(cli(dir, "attest", "HEAD", "--show")).files["a.js"], 100);
  assert.match(cli(dir, "status"), /attested commits: 1/);

  assert.throws(() => cli(dir, "attest", "HEAD", "--ai", "10"), "won't overwrite without --force");
  assert.throws(() => cli(dir, "attest", "HEAD", "--force", "--file", "nope.js=10"), "file must be in the commit");
  assert.throws(() => cli(dir, "attest", "HEAD", "--force", "--ai", "150"), "share must be 0-100");
  assert.throws(() => cli(dir, "attest", "HEAD", "--force", "--ai", "10", "--class", "typo"), "class must be valid");
  cli(dir, "attest", "HEAD", "--force", "--ai", "10");
  assert.equal(ledger(dir)["a.js"].ai_share, 0.1, "--force replaces the note");
  const before = JSON.stringify(ledger(dir));
  cli(dir, "update", "--rebuild");
  assert.equal(JSON.stringify(ledger(dir)), before, "attest's in-place update matches a rebuild");
});

test("an attest note beats inference, and follows the commit through --amend", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  cli(dir, "infer", "on");
  commit(dir, "a.js", "a\n", "feat: a\n\nCo-Authored-By: Claude <noreply@anthropic.com>");
  cli(dir, "update");
  assert.equal(ledger(dir)["a.js"].history[0].source, "co-authored-by");
  cli(dir, "attest", "HEAD", "--ai", "20");
  assert.equal(ledger(dir)["a.js"].history[0].source, "attested", "explicit attestation wins over inference");

  git(dir, "commit", "-q", "--amend", "-m", "feat: a, reworded");
  assert.equal(JSON.parse(cli(dir, "attest", "HEAD", "--show")).ai, 20, "the note moved to the amended commit");
});

test("notes push and pull share attestations between clones", (t) => {
  const base = mkdtempSync(path.join(tmpdir(), "ai-codekeep-test-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  run(base, "git", ["init", "-q", "--bare", "-b", "main", "origin.git"]);
  const clone = (name) => {
    run(base, "git", ["clone", "-q", "origin.git", name]);
    const dir = path.join(base, name);
    for (const [k, v] of [["user.email", `${name}@example.com`], ["user.name", name], ["core.autocrlf", "false"], ["commit.gpgsign", "false"]]) {
      git(dir, "config", k, v);
    }
    return dir;
  };
  const a = clone("a");
  cli(a, "mode", "standard");
  commit(a, "app.js", "x\n", "feat: app");
  cli(a, "update");
  cli(a, "attest", "HEAD", "--ai", "100", "--class", "feature");
  git(a, "add", ".ai-codekeep");
  git(a, "commit", "-q", "-m", "chore: enable ai-codekeep");
  git(a, "push", "-q", "origin", "main");
  cli(a, "notes", "push");

  const b = clone("b");
  cli(b, "update");
  assert.equal(ledger(b)["app.js"].ai_share, 0, "a plain clone has no notes yet");
  cli(b, "notes", "pull");
  assert.equal(ledger(b)["app.js"].ai_share, 1, "pull brings the note and rebuilds");
  assert.deepEqual(ledger(b), ledger(a), "both clones now agree");
});

test("with hooks installed, notes travel with plain git push and git pull", (t) => {
  const base = mkdtempSync(path.join(tmpdir(), "ai-codekeep-test-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  run(base, "git", ["init", "-q", "--bare", "-b", "main", "origin.git"]);
  const clone = (name) => {
    run(base, "git", ["clone", "-q", "origin.git", name]);
    const dir = path.join(base, name);
    for (const [k, v] of [
      ["user.email", `${name}@example.com`],
      ["user.name", name],
      ["core.autocrlf", "false"],
      ["commit.gpgsign", "false"],
      ["pull.rebase", "false"],
    ]) {
      git(dir, "config", k, v);
    }
    return dir;
  };
  const remoteHasNotes = (dir) => git(dir, "ls-remote", "origin", "refs/notes/ai-codekeep") !== "";

  // Alice enables tracking, attests, and pushes the normal way.
  const alice = clone("alice");
  cli(alice, "mode", "standard");
  git(alice, "add", ".ai-codekeep");
  git(alice, "commit", "-q", "-m", "chore: enable ai-codekeep");
  cli(alice, "hook", "install");
  commit(alice, "app.js", "x\n", "feat: app");
  cli(alice, "attest", "HEAD", "--ai", "100");
  git(alice, "push", "-q", "origin", "main");
  assert.ok(remoteHasNotes(alice), "git push sent the notes without a separate command");

  // Bob clones, installs the hooks once, and pulls the normal way.
  const bob = clone("bob");
  cli(bob, "hook", "install");
  git(bob, "pull", "-q");
  cli(bob, "update");
  assert.equal(ledger(bob)["app.js"].ai_share, 1, "git pull brought Alice's attestation");

  // Both attest different commits. Neither push is rejected, and no note is lost.
  commit(bob, "lib.js", "y\n", "feat: lib");
  cli(bob, "attest", "HEAD", "--ai", "50");
  git(bob, "push", "-q", "origin", "main");
  commit(alice, "other.js", "z\n", "feat: other");
  cli(alice, "attest", "HEAD", "--ai", "100");
  git(alice, "pull", "-q");
  git(alice, "push", "-q", "origin", "main");
  git(bob, "pull", "-q");
  for (const dir of [alice, bob]) cli(dir, "update");
  for (const [dir, who] of [[alice, "alice"], [bob, "bob"]]) {
    const L = ledger(dir);
    assert.deepEqual([L["app.js"].ai_share, L["lib.js"].ai_share, L["other.js"].ai_share], [1, 0.5, 1], `${who} sees every attestation`);
  }
  assert.deepEqual(ledger(alice), ledger(bob), "both clones agree");

  cli(alice, "hook", "uninstall");
  assert.ok(!existsSync(path.join(alice, ".git", "hooks", "pre-push")), "pre-push hook removed");
  assert.ok(!git(alice, "config", "--get-all", "remote.origin.fetch").includes("notes"), "fetch setting removed");
});

// --- Agent Trace export ---------------------------------------------------------

test("Agent Trace export follows the v0.1 schema rules", (t) => {
  const dir = makeRepo(t);
  commit(dir, "app.js", "a\nb\nc\n", "feat: init\n\nAi-Codekeep-Ledger: ai=100;class=feature;model=openai/gpt-5\nChange-Reason: bootstrap");
  commit(dir, "app.js", "d\ne\n", "fix: bug\n\nAi-Codekeep-Ledger: ai=60;class=bugfix-of-ai-code;incident=true\nChange-Reason: fix #9", { append: true });
  commit(dir, "dir with space/né.txt", "x\n", "docs: plain");
  const recs = exportRecords(dir);
  assert.equal(recs.length, 3);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  for (const r of recs) {
    assert.match(r.version, /^[0-9]+\.[0-9]+$/);
    assert.match(r.id, uuid);
    assert.ok(!Number.isNaN(Date.parse(r.timestamp)));
    assert.equal(r.vcs.type, "git");
    assert.match(r.vcs.revision, /^[0-9a-f]{40}$/);
    for (const f of r.files) {
      for (const c of f.conversations) {
        assert.ok(["human", "ai", "mixed", "unknown"].includes(c.contributor.type));
        for (const rg of c.ranges) assert.ok(rg.start_line >= 1 && rg.end_line >= rg.start_line);
      }
    }
  }
  const [init, fix, plain] = recs;
  assert.deepEqual(init.files[0].conversations[0].contributor, { type: "ai", model_id: "openai/gpt-5" });
  assert.deepEqual(init.files[0].conversations[0].ranges, [{ start_line: 1, end_line: 3 }]);
  assert.equal(fix.files[0].conversations[0].contributor.type, "mixed");
  assert.deepEqual(fix.files[0].conversations[0].ranges, [{ start_line: 4, end_line: 5 }]);
  assert.equal(fix.metadata["ai-codekeep"].reason, "fix #9");
  assert.equal(plain.files[0].path, "dir with space/né.txt", "paths with spaces and non-ASCII survive");
  assert.equal(plain.files[0].conversations[0].contributor.type, "unknown", "no attestation is unknown, not human");
  assert.deepEqual(exportRecords(dir).map((r) => r.id), recs.map((r) => r.id), "ids are stable");
});

// --- inference from other tools' AI disclosures -------------------------------

test("inference: off by default, then each vendor's commit shape, and no false positives", (t) => {
  const dir = makeRepo(t);
  cli(dir, "mode", "standard");
  // [file, message, author], one file per scenario.
  const cases = [
    ["claude-code.txt", "feat: a\n\nCo-Authored-By: Claude <noreply@anthropic.com>"],
    ["claude-human.txt", "feat: b\n\nCo-authored-by: Claude Dupont <claude.dupont@example.com>"],
    ["copilot-agent.txt", "feat: c\n\nCo-authored-by: Alice <alice@example.com>", "Copilot <198982749+Copilot@users.noreply.github.com>"],
    ["assisted.txt", "feat: d\n\nAssisted-by: Gemini:gemini-3-pro"],
    ["explicit.txt", "feat: e\n\nAi-Codekeep-Ledger: ai=20\nCo-Authored-By: Claude <noreply@anthropic.com>"],
    ["dependabot.txt", "chore: f\n\nCo-authored-by: dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>"],
    ["aider.txt", "feat: g\n\nco-authored-by: aider (openai/gpt-5) <noreply@aider.chat>"],
    ["devin-human.txt", "feat: h\n\nCo-authored-by: Devin Smith <devin@example.com>"],
    ["devin-bot.txt", "feat: i", "devin-ai-integration[bot] <158243242+devin-ai-integration[bot]@users.noreply.github.com>"],
    ["cursor-agent.txt", "feat: j", "Cursor Agent <cursoragent@cursor.com>"],
    ["jules.txt", "feat: k", "google-labs-jules[bot] <161369871+google-labs-jules[bot]@users.noreply.github.com>"],
    ["inhouse.txt", "feat: l", "acme-codegen <bot@acme.internal>"],
  ];
  for (const [file, message, author] of cases) commit(dir, file, `${file}\n`, message, { author });

  cli(dir, "update");
  assert.equal(ledger(dir)["claude-code.txt"].last_touched_by, "human", "off by default");
  assert.equal(ledger(dir)["copilot-agent.txt"].history[0].source, null);

  cli(dir, "infer", "on"); // rebuilds the cache
  const expected = {
    "claude-code.txt": ["co-authored-by", 0.5, "ai"],
    "claude-human.txt": [null, 0, "human"],
    "copilot-agent.txt": ["agent-author", 1, "ai"],
    "assisted.txt": ["assisted-by", 0.5, "ai"],
    "explicit.txt": ["trailer", 0.2, "human"],
    "dependabot.txt": [null, 0, "human"],
    "aider.txt": ["co-authored-by", 0.5, "ai"],
    "devin-human.txt": [null, 0, "human"],
    "devin-bot.txt": ["agent-author", 1, "ai"],
    "cursor-agent.txt": ["agent-author", 1, "ai"],
    "jules.txt": ["agent-author", 1, "ai"],
    "inhouse.txt": [null, 0, "human"],
  };
  const L = ledger(dir);
  for (const [file, [source, share, who]] of Object.entries(expected)) {
    assert.deepEqual([L[file].history[0].source, L[file].ai_share, L[file].last_touched_by], [source, share, who], file);
  }
  assert.equal(L["claude-code.txt"].confidence, "inferred");
  assert.match(cli(dir, "report"), /Inferred from other tools' AI disclosures: 7 commit\(s\)/);
  assert.ok(!readFileSync(path.join(dir, ".ai-codekeep", "ledger.json"), "utf8").includes("anthropic.com"),
    "the ledger never stores matched identities");

  const byFile = (file) => exportRecords(dir).find((r) => r.files.some((f) => f.path === file));
  assert.equal(byFile("copilot-agent.txt").files[0].conversations[0].contributor.type, "ai");
  assert.equal(byFile("claude-code.txt").files[0].conversations[0].contributor.type, "mixed");
  assert.equal(byFile("assisted.txt").metadata["ai-codekeep"].inferred_from, "assisted-by");

  assert.throws(() => cli(dir, "infer", "add", "(unclosed"), "invalid regex rejected");
  cli(dir, "infer", "add", "acme-codegen");
  assert.equal(ledger(dir)["inhouse.txt"].history[0].source, "agent-author", "custom pattern applies after rebuild");
  cli(dir, "mode", "audit");
  assert.match(cli(dir, "infer"), /on \(1 custom pattern/, "mode changes keep inference settings");
  cli(dir, "infer", "remove", "acme-codegen");
  cli(dir, "infer", "off");
  assert.equal(ledger(dir)["claude-code.txt"].last_touched_by, "human", "turning it off rebuilds back");
});
