"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { humanReport } = require("../skills/audit-project-health/scripts/audit-project");

function reportFor(stoppedBy) {
  return {
    projectName: "Example", status: "Watch", stack: ["Generic"], fileCount: 1, durationMs: 3,
    limits: { maxFiles: 5, maxFileBytes: 8, maxTotalBytes: 20, maxDurationMs: 40 },
    summary: { confirmed: 0, likely: 0, recommendation: 0 }, findings: [], notices: [],
    scan: { complete: !stoppedBy.length, stoppedBy, unjudgedSources: [] }, disclaimer: "Static evidence only.",
  };
}

for (const [stoppedBy, labels] of [
  [["files"], "the 5-file bound"],
  [["bytes"], "the 20-byte text bound"],
  [["time"], "the 40ms time bound"],
  [["wall"], "the 400ms wall-clock ceiling"],
  [["files", "bytes", "time", "wall"],
    "the 5-file bound and the 20-byte text bound and the 40ms time bound and the 400ms wall-clock ceiling"],
]) {
  test(`G4: the Incomplete line spells out ${stoppedBy.join(", ")}`, () => {
    const report = reportFor(stoppedBy);
    const original = JSON.stringify(report);
    assert.equal(humanReport(report).split("\n")[2], `Incomplete: stopped at ${labels}. The rest was not checked.`);
    assert.equal(JSON.stringify(report), original);
  });
}

test("G4: a complete report has no Incomplete line", () => {
  const report = reportFor([]);
  assert.match(humanReport(report).split("\n")[2], /^Confirmed /);
});

for (const file of ["SKILL.md", "references/stack-checks.md"]) {
  test(`G5: ${file} explains what the processing-time budget can promise`, () => {
    const contents = fs.readFileSync(path.join(__dirname, "../skills/audit-project-health", file), "utf8");
    assert.match(contents, /processing time varies much less than wall time/i);
    assert.match(contents, /heavy load can still change processing time/i);
    assert.match(contents, /near the bound can (?:still )?stop on a very busy machine/i);
    assert.match(contents, /Incomplete[^\n]+keeps every finding it proved/);
  });
}
