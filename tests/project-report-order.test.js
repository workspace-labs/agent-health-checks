"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { auditProject, humanReport } = require("../skills/audit-project-health/scripts/audit-project");
const { scanBudget } = require("../skills/audit-project-health/scripts/project-budget");
const { fixture, manifest } = require("./support/round3b-project");

test("TEST-9 reversed and shuffled directory listings admit the same sources under a file bound", t => {
  const { root } = fixture(t, {
    "package.json": manifest({}),
    "entry.js": "",
    "other/A.js": "",
    "other/z.js": "",
    "src/a.js": "",
    "src/B.js": "",
    "src/Z.js": "",
    "nested/package.json": "{}",
  });
  const readdir = fs.readdirSync;
  const open = fs.openSync;
  const read = [];
  let reorder = entries => entries;
  t.mock.method(fs, "readdirSync", (directory, ...args) => {
    const entries = readdir(directory, ...args);
    if (typeof directory === "string" && (directory === root || directory.startsWith(root + path.sep))) {
      return reorder(entries);
    }
    return entries;
  });
  t.mock.method(fs, "openSync", (file, flags, ...args) => {
    if (typeof file === "string" && typeof flags === "number" && file.startsWith(root + path.sep)) {
      read.push(path.relative(root, file).split(path.sep).join("/"));
    }
    return open(file, flags, ...args);
  });

  function scan(order) {
    reorder = order;
    read.length = 0;
    const { durationMs, ...report } = auditProject({ path: root, limits: { maxFiles: 5 } });
    assert.deepEqual(read, ["package.json", "entry.js", "src/B.js", "src/Z.js", "src/a.js"]);
    assert.deepEqual(report.scan.stoppedBy, ["files"]);
    assert.deepEqual(report.scan.unjudgedSources, ["other/A.js", "other/z.js"]);
    assert.deepEqual(report.findings.map(({ code }) => code), ["source-not-read", "scan-limit"]);
    return report;
  }
  const original = scan(entries => entries);
  assert.deepEqual(scan(entries => [...entries].reverse()), original);
  assert.deepEqual(scan(entries => [
    ...entries.filter((_, index) => index % 2 === 1).reverse(),
    ...entries.filter((_, index) => index % 2 === 0),
  ]), original);
});

test("TEST-9 listing time bound preserves source-first directory discovery across disk orders", t => {
  const { root } = fixture(t, {
    "src/first.js": "",
    "a-tree/second.js": "",
    "m-tree/third.js": "",
    "z-tree/last.js": "",
  });
  const readdir = fs.readdirSync;
  let now = 0;
  let spent = 0;
  let directoryOrder;
  const visited = [];
  t.mock.method(Date, "now", () => now);
  t.mock.method(performance, "now", () => now);
  t.mock.method(process, "cpuUsage", () => ({ user: spent, system: 0 }));
  t.mock.method(fs, "readdirSync", (directory, ...args) => {
    const entries = readdir(directory, ...args);
    if (directory === root && args[0]?.withFileTypes) {
      return directoryOrder.map(name => entries.find(entry => entry.name === name));
    }
    if (typeof directory === "string" && directory.startsWith(root + path.sep)) {
      const name = path.basename(directory);
      if (!visited.includes(name)) visited.push(name);
      if (name === "m-tree") {
        now = 2;
        spent = 25_000;
      }
    }
    return entries;
  });
  for (const order of [
    ["README.md", "z-tree", "m-tree", "a-tree", "src"],
    ["z-tree", "a-tree", "src", "README.md", "m-tree"],
  ]) {
    directoryOrder = order;
    visited.length = 0;
    now = 0;
    spent = 0;
    const report = auditProject({ path: root, limits: { maxDurationMs: 50 } });
    assert.deepEqual(visited, ["src", "a-tree", "m-tree"]);
    assert.deepEqual(report.scan.stoppedBy, ["time"]);
    assert.equal(report.fileCount, 4);
  }
});

test("TEST-9 findings sort by severity, confidence, file, line, and code", t => {
  const { root } = fixture(t, {
    "package.json": manifest({ main: "absent.js", bin: "absent-bin.js" }),
    "a.js": "require('./a-missing');\nrequire('./z-missing');\neval(value);\ntry { work(); } catch {}",
    "b.js": "require('./missing');",
    "c.js": Buffer.from([0]),
    "sample.go": "",
    "sample.py": "",
    "sample.rs": "",
  });
  const report = auditProject({ path: root });
  assert.deepEqual(report.findings.map(({ code, file, line }) => [code, file, line]), [
    ["broken-relative-import", "a.js", 1], ["broken-relative-import", "a.js", 2],
    ["broken-relative-import", "b.js", 1], ["missing-package-bin", "package.json", 1],
    ["missing-package-entry", "package.json", 1], ["dynamic-code-execution", "a.js", 3],
    ["empty-catch", "a.js", 4], ["source-not-read", ".", 1],
    ["code-not-examined", ".", 1],
  ]);
  assert.deepEqual(report.scan.unjudgedSources, ["c.js"]);
  assert.match(report.notices.find(item => item.code === "code-coverage").message, /Go, Python, Rust\.$/);
  assert.match(report.findings.at(-1).message, /^Go, Python, Rust code was not examined\.$/);
  const lines = humanReport(report).split("\n");
  const groups = lines.flatMap(line => {
    const match = line.match(/^  ".+":\d+ · [a-z]+ · ([a-z-]+)$/);
    return match ? [match[1]] : [];
  });
  assert.deepEqual(groups, [
    "broken-relative-import", "missing-package-bin", "missing-package-entry", "dynamic-code-execution",
    "source-not-read", "empty-catch", "code-not-examined",
  ]);
});

test("TEST-9 unread paths merge deferred and failed files in path order", t => {
  const { root } = fixture(t, { "a.js": Buffer.from([0]), "src/Z.js": "", "other/m.js": "" });
  const report = auditProject({ path: root, limits: { maxFiles: 1 } });
  assert.deepEqual(report.scan.unjudgedSources, ["a.js", "other/m.js", "src/Z.js"]);
  assert.match(report.findings.find(item => item.code === "source-not-read").message, /a\.js, other\/m\.js, src\/Z\.js$/);
});

test("TEST-9 boundary path lists and their notices retain their documented order", t => {
  const { root } = fixture(t, {
    ".gitignore": "ignored-*/\n.env.*\n",
    ".env.z": "", ".env.A": "",
    "src/Z/package.json": "{}", "packages/A/package.json": "{}",
    "modules/.nuxt/skip.js": "", "modules/.cache/skip.js": "",
    "ignored-z/app.js": "", "ignored-A/app.js": "",
    "src/z.min.js": "", "src/A.min.js": "",
    "src/z.js": Buffer.from([0]), "src/A.js": Buffer.from([0]),
  });
  const report = auditProject({ path: root });
  const codes = report.notices.map(item => item.code);
  assert.deepEqual(codes, [
    "binary-source-skipped", "nested-packages-not-judged", "folders-not-judged",
    "git-ignored-folders", "bundled-files-not-judged", "secret-file-ignored", "code-coverage",
  ]);
  for (const [code, paths] of [
    ["binary-source-skipped", ["src/A.js", "src/z.js"]],
    ["nested-packages-not-judged", ["packages/A/package.json", "src/Z/package.json"]],
    ["folders-not-judged", ["modules/.cache", "modules/.nuxt"]],
    ["git-ignored-folders", ["ignored-A", "ignored-z"]],
    ["secret-file-ignored", [".env.A", ".env.z"]],
    ["bundled-files-not-judged", ["src/A.min.js", "src/z.min.js"]],
  ]) {
    const notice = report.notices.find(item => item.code === code);
    const [first, second] = paths.map(file => notice.message.indexOf(file));
    assert.ok(first >= 0 && second > first, notice.message);
    assert.deepEqual(notice.paths, paths, code);
  }
  assert.deepEqual(report.scan.unjudgedSources, ["src/A.js", "src/z.js"]);
  assert.match(report.findings.find(item => item.code === "source-not-read").message, /src\/A\.js, src\/z\.js$/);
});

test("TEST-9 report orders multiple stopping rules even if recorded in reverse", t => {
  const { root } = fixture(t);
  const report = auditProject({ path: root });
  const limits = { maxFiles: 3, maxTotalBytes: 8, maxDurationMs: 5 };
  const budget = scanBudget(limits);
  for (const bound of ["wall", "time", "bytes", "files"]) budget.stop(bound);
  const scan = budget.scan();
  assert.deepEqual(scan.stoppedBy, ["files", "bytes", "time", "wall"]);
  assert.equal(budget.notice().message,
    "Stopped at the 3-file bound. Stopped at the 8-byte text bound. Stopped after the 5ms time bound. Stopped after the 50ms wall-clock ceiling.");
  assert.equal(humanReport({ ...report, limits, scan }).split("\n")[2],
    "Incomplete: stopped at the 3-file bound and the 8-byte text bound and the 5ms time bound and the 50ms wall-clock ceiling. The rest was not checked.");
});

test("TEST-9 protected-file evidence is ordered by the full relative path", t => {
  const { root } = fixture(t, {
    ".env.z": "", ".env.A": "", "src/.env": "", "packages/.env": "",
  });
  const report = auditProject({ path: root });
  const evidence = report.findings.find(item => item.code === "secret-files-present");
  assert.equal(evidence.file, ".env.A");
  assert.match(evidence.verify, /Files: \.env\.A, \.env\.z, packages\/\.env, src\/\.env\.$/);
  assert.match(humanReport(report), /^  Verify: .+full text in --json\)$/m);
});

test("TEST-9 intentional large asset paths are sorted independently of size", t => {
  const { root } = fixture(t, {
    "package.json": manifest({ main: "app.js", build: { files: ["app.js"] }, projectDoctor: {
      intentionalLargeAssets: ["docs/z.pdf", "docs/A.pdf"].map(file => ({ path: file, kind: "human-deliverable" })),
    } }),
    "app.js": "",
    "docs/A.pdf": Buffer.alloc(1_048_577),
    "docs/z.pdf": Buffer.alloc(1_500_000),
  });
  const report = auditProject({ path: root });
  const assets = report.notices.find(item => item.code === "intentional-large-asset");
  assert.ok(assets?.message.includes("docs/A.pdf, docs/z.pdf"));
  assert.doesNotMatch(assets.message, /docs\/z\.pdf, docs\/A\.pdf/);
});

test("TEST-9 root lockfile notices order by size then path for ties", t => {
  const { root } = fixture(t, {
    "package.json": manifest({}),
    "npm-shrinkwrap.json": Buffer.alloc(1_300_000, 65),
    "pnpm-lock.yaml": Buffer.alloc(1_300_000, 65),
    "yarn.lock": Buffer.alloc(1_500_000, 65),
  });
  const report = auditProject({ path: root });
  assert.deepEqual(report.notices.filter(item => item.code === "large-root-lockfile").map(item => item.message), [
    "Root lockfile yarn.lock (1.43 MiB) was excluded from the large-file finding.",
    "Root lockfile npm-shrinkwrap.json (1.24 MiB) was excluded from the large-file finding.",
    "Root lockfile pnpm-lock.yaml (1.24 MiB) was excluded from the large-file finding.",
  ]);
  assert.ok(report.findings.every(item => item.code !== "large-project-files"));
});

test("TEST-9 size evidence identifies the largest file independently of path ordering", t => {
  const smaller = Buffer.alloc(1_048_577, 65);
  const larger = Buffer.alloc(1_400_000, 65);
  const { root } = fixture(t, {
    "figures/a.png": smaller, "figures/z.png": larger, "figures/Zeta.png": larger,
  });
  const report = auditProject({ path: root });
  const finding = report.findings.find(item => item.code === "large-project-files");
  assert.match(finding.message, /largest is figures\/Zeta\.png/);
  assert.equal(finding.file, "figures/Zeta.png");
  assert.deepEqual(finding.locations, [
    { file: "figures/Zeta.png", line: 1, size: larger.length },
    { file: "figures/a.png", line: 1, size: smaller.length },
    { file: "figures/z.png", line: 1, size: larger.length },
  ]);
});
