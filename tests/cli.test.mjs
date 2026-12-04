// End-to-end tests: every test drives the real CLI against a throwaway git
// repository in the OS temp directory. Zero dependencies — node:test only.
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
  assert.match(cli(dir, "update"), /not enabled/);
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
  assert.match(cli(dir, "hook", "status"), /target is missing/);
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
  assert.match(out, /Incident rate — AI-authored: 50\.0%, human-authored: 100\.0%/);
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
  // [file, message, author] — one file per scenario.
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
