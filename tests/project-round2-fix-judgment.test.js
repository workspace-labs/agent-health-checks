"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { auditProject, humanReport } = require("../skills/audit-project-health/scripts/audit-project");

function fixture(t, sources) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "project-judgment-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries({
    "README.md": "# Example",
    "package.json": '{"scripts":{"test":"node --test"}}',
    ...sources,
  })) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return root;
}

function clockAfterRead(t, root, processingByPath) {
  let cpu = 0;
  let time = 0;
  const opened = new Map();
  const open = fs.openSync;
  const close = fs.closeSync;
  const read = fs.readSync;
  t.mock.method(Date, "now", () => 1000 + time);
  t.mock.method(performance, "now", () => time);
  t.mock.method(process, "cpuUsage", () => ({ user: cpu * 1000, system: 0 }));
  t.mock.method(fs, "openSync", (file, ...args) => {
    const fd = open(file, ...args);
    opened.set(fd, path.relative(root, file).split(path.sep).join("/"));
    return fd;
  });
  t.mock.method(fs, "closeSync", fd => {
    opened.delete(fd);
    return close(fd);
  });
  const reads = [];
  t.mock.method(fs, "readSync", (fd, ...args) => {
    const count = read(fd, ...args);
    const rel = opened.get(fd);
    if (rel) reads.push(rel);
    if (Object.hasOwn(processingByPath, rel)) {
      time += processingByPath[rel];
      cpu += processingByPath[rel];
    }
    return count;
  });
  return reads;
}

test("G1 a read source and a parsed package cannot make a zero-judgment stop look like Watch", t => {
  const root = fixture(t, { "src/main.js": "void 0;" });
  clockAfterRead(t, root, { "src/main.js": 50 });
  const report = auditProject({ path: root, limits: { maxDurationMs: 50 } });
  assert.equal(report.statusKey, "unavailable");
  assert.deepEqual(report.scan, { complete: false, stoppedBy: ["time"], unjudgedSources: ["src/main.js"] });
  assert.match(humanReport(report), /Stopped before any file was judged\./);
});

test("G2 leave CPU for both priority rule passes before reading lower-ranked source", t => {
  const root = fixture(t, {
    "src/main.js": "require('./gone');",
    "lib/late.js": "void 0;",
  });
  const reads = clockAfterRead(t, root, { "src/main.js": 40, "lib/late.js": 11 });
  const report = auditProject({ path: root, limits: { maxDurationMs: 50 } });
  assert.equal(report.status, "Needs attention");
  assert.deepEqual(report.scan, { complete: false, stoppedBy: ["time"], unjudgedSources: ["lib/late.js"] });
  assert.ok(report.findings.some(item => item.file === "src/main.js" && item.code === "broken-relative-import"));
  assert.ok(report.notices.some(item => item.code === "code-coverage" && item.message.includes("examined 1 ")));
  assert.ok(!reads.includes("lib/late.js"));
});

test("G2 both passes finish for src before a later admitted library uses the CPU limit", t => {
  const root = fixture(t, {
    "src/main.js": "require('./gone');",
    "lib/late.js": "require('./checks/deeper/unverified');",
    "lib/checks/deeper/control.txt": "",
  });
  let time = 0;
  t.mock.method(Date, "now", () => 1000 + time);
  t.mock.method(performance, "now", () => time);
  t.mock.method(process, "cpuUsage", () => ({ user: time * 1000, system: 0 }));
  const list = fs.readdirSync;
  let visits = 0;
  t.mock.method(fs, "readdirSync", (directory, ...args) => {
    const entries = list(directory, ...args);
    if (directory === path.join(root, "lib", "checks") && ++visits === 2) time = 50;
    return entries;
  });
  const report = auditProject({ path: root, limits: { maxDurationMs: 50 } });
  assert.equal(report.status, "Needs attention");
  assert.deepEqual(report.scan, { complete: false, stoppedBy: ["time"], unjudgedSources: ["lib/late.js"] });
  assert.ok(report.findings.some(item => item.file === "src/main.js" && item.code === "broken-relative-import"));
  assert.ok(report.notices.some(item => item.code === "code-coverage" && item.message.includes("examined 1 ")));
});
