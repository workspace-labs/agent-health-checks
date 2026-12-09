"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { auditProject, DEFAULT_LIMITS, humanReport } = require("../skills/audit-project-health/scripts/audit-project");

function project(t, files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "project-r2-scan-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, value] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  }
  return root;
}

function fixedClock(t) {
  let elapsed = 0;
  let monotone = 0;
  let cpu = 0;
  t.mock.method(Date, "now", () => 1000 + elapsed);
  t.mock.method(performance, "now", () => monotone);
  t.mock.method(process, "cpuUsage", () => ({ user: cpu * 600, system: cpu * 400 }));
  return {
    advance(processing, wall) {
      cpu += processing;
      elapsed += wall;
      monotone += Math.max(2, wall);
    },
  };
}

function afterRead(t, callback) {
  const read = fs.readSync;
  t.mock.method(fs, "readSync", (...args) => {
    const bytes = read(...args);
    callback(bytes);
    return bytes;
  });
}

test("TEST-6 pins every documented default", () => {
  assert.deepEqual(DEFAULT_LIMITS, {
    maxFiles: 2400, maxFileBytes: 524288, maxTotalBytes: 14680064, maxDurationMs: 1600,
  });
});

test("R1 OUT-1 and REAL-7 keep a proven import and name both bounds once", t => {
  const root = project(t, { "src/app.js": "require('./missing')", "x.txt": "x".repeat(80), "z.txt": "" });
  fixedClock(t);
  const report = auditProject({ path: root, limits: { maxFiles: 2, maxTotalBytes: 60 } });
  assert.equal(report.status, "Needs attention");
  assert.deepEqual(report.scan, { complete: false, stoppedBy: ["files", "bytes"], unjudgedSources: [] });
  assert.ok(report.findings.some(item => item.code === "broken-relative-import"));
  const stops = report.findings.filter(item => item.code === "scan-limit");
  assert.equal(stops.length, 1);
  assert.match(stops[0].message, /2-file.*60-byte/);
  assert.equal(humanReport(report).split("\n")[2],
    "Incomplete: stopped at the 2-file bound and the 60-byte text bound. The rest was not checked.");
});

test("R1 LIM-5 a wall stop before judgment is unavailable", t => {
  const root = project(t, { "src/app.js": "require('./missing')" });
  const clock = fixedClock(t);
  afterRead(t, () => clock.advance(0, 500));
  const report = auditProject({ path: root, limits: { maxDurationMs: 50 } });
  assert.equal(report.statusKey, "unavailable");
  assert.deepEqual(report.scan.stoppedBy, ["wall"]);
  assert.match(humanReport(report), /Stopped before any file was judged\. Run again on a quieter machine or with a higher --max-duration-ms\./);
});

test("R2 LIM-1 summed processing time is separate from elapsed time", t => {
  const root = project(t, { "app.js": "require('./missing')" });
  const clock = fixedClock(t);
  afterRead(t, () => clock.advance(0, 180));
  const report = auditProject({ path: root, limits: { maxDurationMs: 50 } });
  assert.equal(report.durationMs, 180);
  assert.equal(report.status, "Needs attention");
  assert.deepEqual(report.scan.stoppedBy, []);
});

test("R3 LIM-1 after a half-budget listing stop read and judge the sources discovered so far", t => {
  const root = project(t, {
    "package.json": '{"scripts":{"test":"node --test"}}',
    "src/app.js": "require('./missing')", "zz-unlisted/file.txt": "data",
  });
  const clock = fixedClock(t);
  const read = fs.readdirSync;
  t.mock.method(fs, "readdirSync", (file, ...args) => {
    const result = read(file, ...args);
    if (file === path.join(root, "zz-unlisted")) clock.advance(30, 1);
    return result;
  });
  const report = auditProject({ path: root, limits: { maxDurationMs: 50 } });
  assert.deepEqual(report.scan.stoppedBy, ["time"]);
  assert.ok(report.notices.some(item => /listing/i.test(item.message)));
  assert.ok(report.findings.some(item => item.code === "broken-relative-import"));
  assert.ok(report.stack.includes("JavaScript"));
});

test("R3 LIM-2 and LIM-4 root src wins both file slots and text bytes", t => {
  const root = project(t, {
    "a-docs/a.js": " ".repeat(40), "src/app.js": "require('./missing')", "README.md": "",
  });
  fixedClock(t);
  for (const limits of [{ maxFiles: 1 }, { maxTotalBytes: 25 }]) {
    const report = auditProject({ path: root, limits });
    assert.ok(report.findings.some(item => item.code === "broken-relative-import" && item.file === "src/app.js"));
    assert.deepEqual(report.scan.unjudgedSources, ["a-docs/a.js"]);
  }
});

test("R3 LIM-2 root runtime files come before root src, and a README takes neither budget", t => {
  const root = project(t, { "README.md": "read me", "src/app.js": "require('./src-target')",
    "z.js": "require('./root-target')", "a-docs/app.js": "" });
  fixedClock(t);
  for (const limits of [{ maxFiles: 1 }, { maxTotalBytes: 24 }]) {
    const report = auditProject({ path: root, limits });
    assert.ok(report.findings.some(item => item.code === "broken-relative-import" && item.file === "z.js"));
    assert.deepEqual(report.scan.unjudgedSources, ["a-docs/app.js", "src/app.js"]);
  }
});

test("R4 LIM-8 exact read expiry retains the source in unjudged and parses a completed manifest", t => {
  const packageText = '{"dependencies":{"electron":"1"},"scripts":{"test":"node --test"}}';
  const root = project(t, { "package.json": packageText, "app.js": "require('./missing')" });
  const clock = fixedClock(t);
  const read = fs.readSync;
  const open = fs.openSync;
  let sourceDescriptor;
  t.mock.method(fs, "openSync", (file, ...args) => {
    const descriptor = open(file, ...args);
    if (file === path.join(root, "app.js")) sourceDescriptor = descriptor;
    return descriptor;
  });
  t.mock.method(fs, "readSync", (descriptor, ...args) => {
    const count = read(descriptor, ...args);
    if (descriptor === sourceDescriptor) clock.advance(50, 1);
    return count;
  });
  const report = auditProject({ path: root, limits: { maxDurationMs: 50 } });
  assert.deepEqual(report.scan.unjudgedSources, ["app.js"]);
  assert.ok(report.stack.includes("Electron"));
  assert.ok(report.notices.some(item => item.code === "code-coverage" && item.message.includes("examined 0")));
  assert.ok(!report.findings.some(item => item.code === "broken-relative-import"));
});

test("R5 LIM-3 and PKG-8 a file or byte stop retains verified package and name absences", t => {
  const root = project(t, {
    "package.json": '{"main":"no.js","bin":"no-bin.js","dependencies":{"workbox":"1"},"scripts":{"test":"node --test"}}',
    "z.txt": "text".repeat(70),
  });
  fixedClock(t);
  for (const limits of [{ maxFiles: 1 }, { maxTotalBytes: 200 }]) {
    const report = auditProject({ path: root, limits });
    const codes = report.findings.map(item => item.code);
    for (const code of ["missing-package-entry", "missing-package-bin", "missing-lockfile", "missing-readme"]) {
      assert.ok(codes.includes(code), code);
    }
    assert.ok(!codes.includes("pwa-missing-worker"));
    assert.ok(report.notices.some(item => item.code === "file-not-checked" && item.message.includes("Source service worker")));
  }
});

test("R6 LIM-9 known media and sniffed binary do not use the text budget", t => {
  const root = project(t, {
    "assets/photo.heic": Buffer.alloc(100, 1),
    "assets/sniffed.dat": Buffer.alloc(9000),
    "README.md": "ready",
  });
  fixedClock(t);
  const report = auditProject({ path: root, limits: { maxTotalBytes: 10 } });
  assert.equal(report.totalBytes, 5);
  assert.deepEqual(report.scan, { complete: true, stoppedBy: [], unjudgedSources: [] });
  assert.ok(report.notices.some(item => item.code === "binary-source-skipped" && item.count === 2));
});

test("R3 processes known root files when the root listing uses half the CPU budget", t => {
  const root = project(t, { "package.json": '{"scripts":{"test":"node --test"}}',
    "app.js": "require('./missing')" });
  const clock = fixedClock(t);
  const list = fs.readdirSync;
  let first = true;
  t.mock.method(fs, "readdirSync", (...args) => {
    const entries = list(...args);
    if (first && args[0] === root) {
      first = false;
      clock.advance(25, 1);
    }
    return entries;
  });
  const report = auditProject({ path: root, limits: { maxDurationMs: 50 } });
  assert.equal(report.status, "Needs attention");
  assert.deepEqual(report.scan, { complete: false, stoppedBy: ["time"], unjudgedSources: [] });
  assert.equal(report.fileCount, 2);
});

test("H1 a listing cut short before any runtime source is found is unavailable", t => {
  const metadata = {
    "README.md": "# Example",
    "package.json": '{"scripts":{"test":"node --test"}}',
    "package-lock.json": "{}",
  };
  const root = project(t, { ...metadata, "src/main.js": "void 0;" });
  const sourceFree = project(t, metadata);
  const clock = fixedClock(t);
  const list = fs.readdirSync;
  t.mock.method(fs, "readdirSync", (directory, ...args) => {
    const entries = list(directory, ...args);
    if (directory === root) clock.advance(25, 1);
    return entries;
  });
  const open = fs.openSync;
  t.mock.method(fs, "openSync", (file, ...args) => {
    const descriptor = open(file, ...args);
    if (file === path.join(sourceFree, "package-lock.json")) clock.advance(50, 1);
    return descriptor;
  });

  const limits = { maxDurationMs: 50 };
  const control = auditProject({ path: sourceFree, limits });
  assert.deepEqual(control.scan, { complete: false, stoppedBy: ["time"], unjudgedSources: [] });
  assert.equal(control.statusKey, "watch");

  const report = auditProject({ path: root, limits });
  assert.deepEqual(report.scan, { complete: false, stoppedBy: ["time"], unjudgedSources: [] });
  assert.equal(report.fileCount, 3);
  const output = humanReport(report);
  assert.match(output, /Directory listing stopped early\./);
  assert.match(output, /Code rules examined 0 JavaScript\/TypeScript files/);
  assert.equal(report.statusKey, "unavailable");
  assert.match(output, /Stopped before any file was judged\./);
});

test("R4 names a listed but unreadable source in JSON", t => {
  const root = project(t, { "app.js": "require('./missing')" });
  fixedClock(t);
  const open = fs.openSync;
  t.mock.method(fs, "openSync", (file, ...args) => {
    if (file === path.join(root, "app.js")) throw Object.assign(new Error("fixture denied"), { code: "EACCES" });
    return open(file, ...args);
  });
  const report = auditProject({ path: root });
  assert.deepEqual(report.scan.unjudgedSources, ["app.js"]);
  assert.ok(report.notices.some(item => item.code === "unreadable-file"));
  assert.deepEqual(report.findings.filter(item => item.code === "source-not-read").map(item => item.message),
    ["1 JavaScript or TypeScript source file was not read: app.js"]);
});

for (const [bound, processing, wall] of [["time", 50, 1], ["wall", 0, 500]]) {
  test("R1 and TEST-6 preserve a proved import during a " + bound + " stop in the import pass", t => {
    const root = project(t, {
      "a.js": "require('./proved-absent'); require('./checks/deeper/not-checked');",
      "checks/deeper/control.txt": "",
    });
    const clock = fixedClock(t);
    const list = fs.readdirSync;
    const checks = path.join(root, "checks");
    let listingVisits = 0;
    let inspectedAfterStop = false;
    t.mock.method(fs, "readdirSync", (directory, ...args) => {
      if (directory === path.join(checks, "deeper") && listingVisits > 1) inspectedAfterStop = true;
      const entries = list(directory, ...args);
      if (directory === checks && ++listingVisits === 2) clock.advance(processing, wall);
      return entries;
    });
    const report = auditProject({ path: root, limits: { maxDurationMs: 50 } });
    assert.equal(report.status, "Needs attention");
    assert.deepEqual(report.scan, { complete: false, stoppedBy: [bound], unjudgedSources: ["a.js"] });
    assert.deepEqual(report.findings.filter(item => item.code === "broken-relative-import").map(item => item.message),
      ["Relative import does not resolve: ./proved-absent"]);
    assert.ok(!inspectedAfterStop);
  });
}

test("R4 and TEST-6 a stop during the source rules does not inflate examined coverage", t => {
  const root = project(t, { "app.js": "const COVERAGE_PHASE = true; require('./missing');" });
  const clock = fixedClock(t);
  const match = String.prototype.match;
  t.mock.method(String.prototype, "match", function (pattern) {
    if (String(this).includes("COVERAGE_PHASE") && pattern?.source.startsWith("catch")) clock.advance(50, 1);
    return match.call(this, pattern);
  });
  const report = auditProject({ path: root, limits: { maxDurationMs: 50 } });
  assert.equal(report.status, "Needs attention");
  assert.deepEqual(report.scan, { complete: false, stoppedBy: ["time"], unjudgedSources: ["app.js"] });
  assert.ok(report.notices.some(item => item.code === "code-coverage" && item.message.includes("examined 0")));
});
