"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const cli = path.resolve(__dirname, "../skills/audit-project-health/scripts/audit-project.js");

function scan(t, source, targetPresent = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "checker-ternary-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "README.md"), "");
  fs.writeFileSync(path.join(root, "main.cjs"), source);
  if (targetPresent) fs.writeFileSync(path.join(root, "config.local.js"), "");
  const processResult = spawnSync(process.execPath, [cli, "--path", root, "--json"], { encoding: "utf8", timeout: 4000 });
  assert.ifError(processResult.error);
  const report = JSON.parse(processResult.stdout);
  return {
    status: report.status, exit: processResult.status,
    findings: report.findings.map(({ code, confidence }) => ({ code, confidence })),
    optional: report.notices.filter(({ code }) => code === "import-optional-absent").map(({ message }) => message),
  };
}

const optionalMessage = "Optional import ./config.local.js in main.cjs is absent (guarded load).";
const confirmed = [{ code: "broken-relative-import", confidence: "confirmed" }];

test("F4 a same-path existsSync ternary guards its true arm", t => {
  const source = "const c = fs.existsSync('./config.local.js') ? require('./config.local.js') : {};";
  assert.deepEqual(scan(t, source), { status: "Healthy", exit: 0, findings: [], optional: [optionalMessage] });
  assert.deepEqual(scan(t, source, true), { status: "Healthy", exit: 0, findings: [], optional: [] });
});

test("F4 a path.join check guards the true-arm import nested in a call", t => {
  const source = "consume(fs.existsSync(path.join(__dirname, './config.local.js')) ? import('./config.local.js') : null);";
  assert.deepEqual(scan(t, source), { status: "Healthy", exit: 0, findings: [], optional: [optionalMessage] });
});

test("F4 the same file is optional only in the true arm", t => {
  const source = "const c = fs.existsSync('./config.local.js') ? require('./config.local.js') : require('./config.local.js');";
  assert.deepEqual(scan(t, source), { status: "Needs attention", exit: 2, findings: confirmed, optional: [optionalMessage] });
});

for (const [label, source] of [
  ["different path", "const c = fs.existsSync('./other.js') ? require('./config.local.js') : {};"],
  ["false arm", "const c = fs.existsSync('./config.local.js') ? {} : require('./config.local.js');"],
  ["negated test", "const c = !fs.existsSync('./config.local.js') ? require('./config.local.js') : {};"],
  ["OR condition", "const c = ready || fs.existsSync('./config.local.js') ? require('./config.local.js') : {};"],
  ["comparison", "const c = ready === fs.existsSync('./config.local.js') ? require('./config.local.js') : {};"],
  ["other statement", "const check = fs.existsSync('./config.local.js'); const c = ready ? require('./config.local.js') : {};"],
  ["quoted check", `const check = "fs.existsSync('./config.local.js')"; const c = ready ? require('./config.local.js') : {};`],
]) {
  test(`F4 an import stays confirmed with a ${label}`, t => {
    assert.deepEqual(scan(t, source), { status: "Needs attention", exit: 2, findings: confirmed, optional: [] });
  });
}
