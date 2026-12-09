"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { auditProject } = require("../skills/audit-project-health/scripts/audit-project");
const { relativeImportLiterals } = require("../skills/audit-project-health/scripts/import-context");

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "project-checker-safety-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

for (const [label, pattern, uncertain] of [
  ["256 characters", "a".repeat(256), false],
  ["257 characters", "a".repeat(257), true],
  ["16 wildcards", "?".repeat(16), false],
  ["17 wildcards", "?".repeat(17), true],
]) {
  test(`R7: a build pattern with ${label} preserves both callers' uncertainty`, t => {
    const root = temporaryDirectory(t);
    const pkg = {
      scripts: { test: "node --test" },
      devDependencies: { electron: "1" },
      build: { files: ["src/**/*", pattern] },
      projectDoctor: { intentionalLargeAssets: [{ path: "report.pdf", kind: "human-deliverable" }] },
    };
    fs.mkdirSync(path.join(root, "scripts"));
    fs.writeFileSync(path.join(root, "scripts", "helper.js"), "console.log('tool');\n".repeat(4));
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(pkg));
    fs.writeFileSync(path.join(root, "package-lock.json"), "{}");
    fs.writeFileSync(path.join(root, "README.md"), "# Example\n");
    fs.writeFileSync(path.join(root, "report.pdf"), Buffer.alloc(1024 * 1024 + 1));

    const report = auditProject({ projectPath: root });
    assert.equal(report.findings.some(item => item.code === "debug-residue"), uncertain);
    assert.equal(report.findings.some(item => item.code === "large-project-files"), uncertain);
    assert.equal(report.notices.some(item => item.code === "tooling-console-output"), !uncertain);
    assert.equal(report.notices.some(item => item.classification === "declared-human-deliverable"), !uncertain);
  });
}

test("R8: the import reader polls its deadline between candidates", () => {
  const imports = "require('./present');\n".repeat(2200);
  const read = [];
  for (const item of relativeImportLiterals(imports, "index.js", () => read.length >= 1000)) read.push(item.spec);
  assert.equal(read.length, 1000);
  assert.ok(read.every(spec => spec === "./present"));
  assert.equal([...relativeImportLiterals(imports, "index.js", () => false)].length, 2200);
});

test("R8: comments before literal import arguments preserve the import", () => {
  const imports = "require(/* note */ './one');\nrequire(// note\n './two');";
  assert.deepEqual([...relativeImportLiterals(imports, "index.js", () => false)].map(item => item.spec), ["./one", "./two"]);
});

for (const name of ["project", "skills"]) {
  test(`R9: the ${name} checker starts inside a module parent`, t => {
    const parent = temporaryDirectory(t);
    fs.writeFileSync(path.join(parent, "package.json"), '{"type":"module"}\n');
    const folder = name === "project" ? "audit-project-health" : "audit-agent-skills";
    const target = path.join(parent, folder);
    fs.cpSync(path.join(__dirname, "..", "skills", folder), target, { recursive: true });
    const script = path.join(target, "scripts", `audit-${name}.js`);
    const result = spawnSync(process.execPath, [script, "--version"], { encoding: "utf8", timeout: 5000 });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.match(result.stdout.trim(), /^\d+\.\d+\.\d+$/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8")), { type: "commonjs" });
  });
}

const cli = require.resolve("../skills/audit-project-health/scripts/project-cli");
const runLargeReport = `
  const { run } = require(process.argv[1]);
  const report = { statusKey: process.argv[2], evidence: "x".repeat(1024 * 1024) };
  process.exitCode = run(["--path", "fixture", "--json"], () => report, "0.0.0");
`;

for (const [statusKey, expectedExit] of [["healthy", 0], ["attention", 2]]) {
  test(`R10: a closed stdout preserves the ${statusKey} exit code`, () => {
    let result;
    if (process.platform === "win32") {
      const closedPipe = `
        process.stdout.write = () => {
          process.nextTick(() => process.stdout.emit("error", Object.assign(new Error("broken pipe"), { code: "EPIPE" })));
          return false;
        };
      `;
      result = spawnSync(process.execPath, ["-e", closedPipe + runLargeReport, cli, statusKey], {
        encoding: "utf8", timeout: 10000,
      });
    } else {
      // A shell pipeline uses an OS pipe. Node's stdio socket pair can instead
      // return ENOTCONN when destroyed, which is a different stdout failure.
      const pipeline = '"$1" -e "$2" "$3" "$4" | head -c 1024; exit "${PIPESTATUS[0]}"';
      result = spawnSync("/bin/bash", ["-c", pipeline, "pipe-check", process.execPath, runLargeReport, cli, statusKey],
        { encoding: "utf8", timeout: 10000 });
      assert.match(result.stdout, /"statusKey"/);
    }
    assert.ifError(result.error);
    assert.equal(result.stderr, "");
    assert.deepEqual({ code: result.status, signal: result.signal }, { code: expectedExit, signal: null });
  });
}

test("R10: another stdout error prints a short message and exits 1", () => {
  const writeFailure = `
    process.stdout.write = () => {
      process.nextTick(() => process.stdout.emit("error", Object.assign(new Error("out of space"), { code: "ENOSPC" })));
      return false;
    };
  `;
  const result = spawnSync(process.execPath, ["-e", writeFailure + runLargeReport, cli, "attention"], {
    encoding: "utf8", timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.deepEqual(result.stderr.trim().split(/\r?\n/), ["Could not write Project Checker output: out of space"]);
});

test("R8 a stop inside the import reader does not publish missing targets from that file", t => {
  const root = temporaryDirectory(t);
  const source = "require('./proof-would-be-missing');\nrequire('./clock-trip');\n";
  fs.writeFileSync(path.join(root, "app.js"), source);
  let cpu = 0;
  t.mock.method(performance, "now", () => cpu === 0 ? 0 : 2);
  t.mock.method(process, "cpuUsage", () => ({ user: cpu, system: 0 }));
  const slice = String.prototype.slice;
  t.mock.method(String.prototype, "slice", function (...args) {
    const result = slice.apply(this, args);
    if (String(this) === source && result === "./clock-trip") cpu = 51000;
    return result;
  });
  const report = auditProject({ path: root, limits: { maxDurationMs: 50 } });
  assert.deepEqual(report.scan.stoppedBy, ["time"]);
  assert.deepEqual(report.scan.unjudgedSources, ["app.js"]);
  assert.ok(!report.findings.some(item => item.code === "broken-relative-import"));
});
