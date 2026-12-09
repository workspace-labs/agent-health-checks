"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createHash } = require("node:crypto");
const { auditProject, humanReport } = require("../skills/audit-project-health/scripts/audit-project");

function fixture(t, files = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "project-round3b-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, contents] of Object.entries({ "README.md": "Example\n", ...files })) {
    const destination = path.join(root, name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, contents);
  }
  return root;
}

const find = (report, code) => report.findings.find(finding => finding.code === code);
const notice = (report, code) => report.notices.find(item => item.code === code);
const packageWithTests = '{"scripts":{"test":"node --test"}}';
const numbered = i => String(i).padStart(3, "0");

test("SRC-05 OUT-3 all four source counts keep ordered locations outside the finding ID", t => {
  const patterns = [
    ["dynamic-code-execution", "eval(input);", 1],
    ["empty-catch", "try { work(); } catch {}", 2],
    ["debug-residue", "debugger; console.log('sample');", 3],
    ["todo-concentration", "// TODO TODO TODO TODO", 4],
  ];
  const source = patterns.map(([, contents]) => contents).join("\n");
  const report = auditProject({ path: fixture(t, { "z.js": source, "a.js": source }) });
  for (const [code, , line] of patterns) {
    const { id, locations, moreLocations, ...identity } = find(report, code);
    const expected = ["a.js", "z.js"].flatMap(file =>
      Array.from({ length: line === 3 ? 2 : line === 4 ? 4 : 1 }, () => ({ file, line })));
    assert.deepEqual(locations, expected, code);
    assert.equal(moreLocations, undefined, code);
    assert.equal(id, createHash("sha256").update(JSON.stringify({ reportDigest: report.digest, ...identity })).digest("hex").slice(0, 24));
  }
});

test("SRC-05 OUT-3 the terminal shows five places while JSON keeps up to fifty", t => {
  const files = Object.fromEntries(Array.from({ length: 55 }, (_, i) => [`src/run-${numbered(i)}.js`, "eval(input);\n"]));
  const report = auditProject({ path: fixture(t, files) });
  const finding = find(report, "dynamic-code-execution");
  assert.deepEqual(finding.locations, Object.keys(files).slice(0, 50).map(file => ({ file, line: 1 })));
  assert.equal(finding.moreLocations, 5);
  const terminal = humanReport(report);
  for (const file of Object.keys(files).slice(0, 5)) assert.ok(terminal.includes(`"${file}":1`), file);
  assert.doesNotMatch(terminal, /run-005/);
  assert.match(terminal, /\+50 more; full list in --json/);
});

test("SRC-05 OUT-3 a single debugger uses singular wording", t => {
  const report = auditProject({ path: fixture(t, { "app.js": "debugger;" }) });
  assert.equal(find(report, "debug-residue").message, "1 debugger or console.log statement remains in source files.");
});

test("OUT-4 grouped imports name five different places and point to JSON", t => {
  const source = Array.from({ length: 7 }, (_, i) => `require('./stub-${numbered(i)}');`).join("\n");
  const report = auditProject({ path: fixture(t, { "app.js": source }) });
  const terminal = humanReport(report);
  assert.match(terminal, /×7 different places/);
  for (let i = 0; i < 5; i++) {
    assert.match(terminal, new RegExp(`"app\\.js":${i + 1}[^\\n]*\\./stub-${numbered(i)}`));
  }
  assert.doesNotMatch(terminal, /stub-005/);
  assert.equal(report.findings.filter(finding => finding.code === "broken-relative-import").length, 7);
  report.findings.push(...Array.from({ length: 9 }, (_, index) => ({
    ...report.findings[0], code: "low-" + index, severity: "low",
  })));
  assert.match(humanReport(report), /findings? not shown; run with --json for every finding/);
});

test("N1 different broken imports use a neutral terminal heading", t => {
  const source = Array.from({ length: 30 }, (_, i) => `require('./gone${i}');`).join("\n");
  const report = auditProject({ path: fixture(t, { "app.js": source }) });
  const terminal = humanReport(report);
  assert.equal(terminal.split("\n").find(line => line.startsWith("[HIGH · confirmed]")),
    "[HIGH · confirmed] Relative imports do not resolve ×24 different places");
  assert.ok(terminal.includes('    "app.js":1 · Relative import does not resolve: "./gone0"'));
  assert.ok(terminal.includes("    +19 more; full list in --json"));
});

test("N1 identical import messages keep the quoted terminal heading", t => {
  const report = auditProject({ path: fixture(t, {
    "app.js": 'require("./gone");\nrequire("./gone");\n',
  }) });
  assert.ok(humanReport(report).split("\n").includes(
    '[HIGH · confirmed] Relative import does not resolve: "./gone" ×2 different places'));
});

test("N1 a different code with mixed messages also uses a neutral terminal heading", t => {
  const report = auditProject({ path: fixture(t, {
    "package.json": '{"bin":{"first":"./gone1.js","second":"./gone2.js"}}',
  }) });
  const heading = humanReport(report).split("\n").find(line => line.startsWith("[HIGH · confirmed]"));
  assert.equal(heading, "[HIGH · confirmed] Package bin entries are missing ×2 different places");
});

test("LIM-10 OUT-10 boundary lists show a count and ten examples while JSON keeps every path", t => {
  const paths = Array.from({ length: 12 }, (_, i) => numbered(i));
  const files = { "package.json": packageWithTests,
    ".gitignore": paths.map(item => `ignored-${item}/`).join("\n") };
  for (const item of paths) {
    files[`nested/pkg-${item}/package.json`] = "{}";
    files[`nested/pkg-${item}/dist/generated.js`] = "";
    files[`ignored-${item}/skipped.txt`] = "";
    files[`huge-${item}.txt`] = "x".repeat(256);
  }
  const report = auditProject({ path: fixture(t, files), limits: { maxFileBytes: 200 } });
  const terminal = humanReport(report);
  for (const [code, expected] of [
    ["nested-packages-not-judged", paths.map(i => `nested/pkg-${i}/package.json`)],
    ["folders-not-judged", paths.map(i => `nested/pkg-${i}/dist`)],
    ["git-ignored-folders", paths.map(i => `ignored-${i}`)],
    ["oversized-text", paths.map(i => `huge-${i}.txt`)],
  ]) {
    const boundary = notice(report, code);
    assert.deepEqual(boundary?.paths, expected, code);
    const line = terminal.split("\n").find(value => value.includes(`[${boundary.classification || code}]`));
    assert.match(line, /\b12\b/, code);
    for (const example of expected.slice(0, 10)) assert.ok(terminal.includes(`"${example}"`), example);
    assert.ok(!terminal.includes(`"${expected[10]}"`), code);
  }
});

test("SRC-06 DOC-06 REAL-10 the root lockfile gets its own non-actionable size notice", t => {
  const size = 1024 * 1024 + 1;
  const lockfile = "package-lock.json";
  const root = fixture(t, { "package.json": packageWithTests, [lockfile]: Buffer.alloc(size, "x") });
  const report = auditProject({ path: root });
  assert.equal(find(report, "large-project-files"), undefined);
  assert.equal(report.status, "Healthy");
  const sizeNotice = notice(report, "large-root-lockfile");
  assert.equal(sizeNotice.actionable, false);
  assert.equal(sizeNotice.size, size);
  assert.match(sizeNotice.message, /package-lock\.json \(1\.00 MiB\)/);
});

test("SRC-06 DOC-06 REAL-10 oversized ordinary files stay visible in path order with byte sizes", t => {
  const bytes = 1024 * 1024;
  const report = auditProject({ path: fixture(t, {
    "yarn.lock": Buffer.alloc(bytes + 1, "x"),
    "nested/pnpm-lock.yaml": Buffer.alloc(bytes + 2, "x"),
    "z.png": Buffer.alloc(2 * bytes),
  }) });
  const finding = find(report, "large-project-files");
  assert.deepEqual([finding.severity, finding.confidence, finding.file],
    ["low", "recommendation", "z.png"]);
  assert.equal(finding.message, "3 files over 1 MiB in the project folder; largest is z.png (2.00 MiB).");
  assert.deepEqual(finding.locations, [
    { file: "nested/pnpm-lock.yaml", line: 1, size: bytes + 2 },
    { file: "yarn.lock", line: 1, size: bytes + 1 },
    { file: "z.png", line: 1, size: 2 * bytes },
  ]);
});

test("SRC-06 already true: Git-ignored and nested package build folders are outside the large-file check", t => {
  const large = Buffer.alloc(1024 * 1024 + 1);
  const report = auditProject({ path: fixture(t, {
    "package.json": packageWithTests,
    ".gitignore": "scratch/\n",
    "scratch/oversized.png": large,
    "nested/package.json": "{}",
    "nested/build/oversized.png": large,
  }) });
  assert.equal(find(report, "large-project-files"), undefined);
  assert.match(notice(report, "git-ignored-folders").message, /scratch/);
  assert.match(notice(report, "folders-not-judged").message, /nested\/build/);
});

test("PKG-7 stack labels match JavaScript, TypeScript and other recognized file types", t => {
  for (const [files, labels] of [
    [{ "package.json": packageWithTests, "main.py": "pass\n", "main.go": "package main\n" }, ["Go", "Python"]],
    [{ "only.tsx": "export {};\n" }, ["TypeScript"]],
    [{ "tsconfig.json": "{}" }, ["TypeScript"]],
    [{ "package.json": '{"devDependencies":{"typescript":"1"}}' }, ["Generic"]],
    [{ "main.cjs": "", "other.ts": "", "theme.css": "" }, ["JavaScript", "TypeScript", "CSS"]],
    [{}, ["Generic"]],
  ]) {
    const report = auditProject({ path: fixture(t, files) });
    assert.deepEqual(report.stack, labels);
  }
});

test("PKG-7 already true: root Electron and PWA rule switches use package evidence", t => {
  const electron = "new BrowserWindow({ webPreferences: { webSecurity: false } });";
  for (const [dependencies, electronExpected, pwaExpected] of [
    [{}, false, false],
    [{ electron: "1" }, true, false],
    [{ workbox: "1" }, false, true],
  ]) {
    const report = auditProject({ path: fixture(t, {
      "app.js": electron,
      "package.json": JSON.stringify({ dependencies, scripts: { test: "node --test" } }),
      "yarn.lock": "",
    }) });
    assert.equal(Boolean(find(report, "electron-web-security")), electronExpected);
    assert.equal(Boolean(find(report, "pwa-missing-manifest")), pwaExpected);
  }
});

for (const [name, text, line, column] of [
  ["trailing comma", '{\n  "name": "sample",\n}', 3, 1],
  ["truncated object", "{", 1, 2],
  ["comment", "{\r\n  // comment\r\n}", 2, 3],
  ["bad escape", '{"name":"\\q"}', 1, 11],
  ["leading zero", '{"value":01}', 1, 11],
  ["trailing input", "true false", 1, 6],
  ["BOM and lone carriage return", '\uFEFF{\r  "x" true}', 2, 7],
]) {
  test(`PKG-12 OUT-11 stable invalid JSON coordinates for ${name}`, t => {
    const report = auditProject({ path: fixture(t, { "package.json": text }) });
    const finding = find(report, "malformed-package-json");
    assert.equal(finding.message, `package.json is not valid JSON (line ${line}, column ${column}).`);
    const second = auditProject({ path: fixture(t, { "package.json": text }) });
    assert.equal(find(second, finding.code).id, finding.id);
  });
}

test("N2 unavailable roots name the requested folder and retain the filesystem error code", t => {
  const root = fixture(t);
  const missingPath = path.join(root, "missing");
  const statSync = fs.statSync;
  t.mock.method(fs, "statSync", (name, ...args) => {
    if (name === root) throw Object.assign(new Error(`Cannot open ${name}`), { code: "EACCES" });
    return statSync(name, ...args);
  });
  for (const [requested, code] of [[missingPath, "ENOENT"], [root, "EACCES"]]) {
    const report = auditProject({ path: requested });
    const message = `Project root is unavailable: the requested folder could not be opened (${code}).`;
    assert.equal(find(report, "project-unavailable").message, message);
    assert.ok(humanReport(report).split("\n").includes(`[HIGH · confirmed] ${message}`));
    assert.equal(report.root, requested);
  }
});

test("OUT-11 failed reads give only the relative place and error code", t => {
  const root = fixture(t, { "closed/item.txt": "", "file.txt": "" });
  const readdirSync = fs.readdirSync;
  const openSync = fs.openSync;
  t.mock.method(fs, "readdirSync", (name, ...args) => {
    if (name === path.join(root, "closed")) throw new Error(`Cannot list directory ${name}`);
    return readdirSync(name, ...args);
  });
  t.mock.method(fs, "openSync", (name, ...args) => {
    if (name === path.join(root, "file.txt")) throw Object.assign(new Error(`Cannot open ${name}`), { code: "EACCES" });
    return openSync(name, ...args);
  });
  const report = auditProject({ path: root });
  assert.equal(find(report, "unreadable-directory").message, "Could not read closed (UNKNOWN).");
  assert.equal(find(report, "unreadable-file").message, "Could not read file.txt (EACCES).");
  assert.ok([...report.findings, ...report.notices].every(item => !item.message.includes(root)));
});

test("OUT-11 already true: raw line-ending changes change the digest and finding IDs", t => {
  const scan = ending => auditProject({ path: fixture(t, { "run.js": `debugger;${ending}` }) });
  const lf = scan("\n");
  const crlf = scan("\r\n");
  assert.notEqual(lf.digest, crlf.digest);
  assert.notEqual(find(lf, "debug-residue").id, find(crlf, "debug-residue").id);
});

test("OUT-11 absolute package entries name bins by key and omit their paths", t => {
  for (const [bin, expected] of [
    ["/private/sample/tool.js", "package.json bin entry points to an absolute path that was not checked."],
    [{ "run-tool": "C:\\private\\sample\\tool.js" }, "package.json bin entry run-tool points to an absolute path that was not checked."],
    [{ "/private/sample/command": "\\\\storage\\sample\\tool.js" }, "package.json bin entry points to an absolute path that was not checked."],
  ]) {
    const report = auditProject({ path: fixture(t, {
      "package.json": JSON.stringify({ bin, scripts: { test: "node --test" } }),
    }) });
    assert.equal(notice(report, "file-not-checked")?.message, expected);
    assert.ok(!humanReport(report).includes("sample"));
  }
  const collision = auditProject({ path: fixture(t, {
    "app.js": "",
    "package.json": JSON.stringify({
      bin: { local: "app.js", "app.js": "/private/sample/archive.js" }, scripts: { test: "node --test" },
    }),
  }) });
  assert.match(notice(collision, "file-not-checked").message, /bin entry app\.js points to an absolute path that was not checked/);
});
