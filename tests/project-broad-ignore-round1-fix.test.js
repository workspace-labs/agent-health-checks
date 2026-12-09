"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { auditProject } = require("../skills/audit-project-health/scripts/audit-project");

function fixture(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "project-broad-ignore-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [relative, contents] of Object.entries({ "README.md": "", ...files })) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }
  return auditProject({ path: root });
}

const brokenLoad = "require('./missing');\n";

function brokenPaths(report) {
  return report.findings.filter(finding => finding.code === "broken-relative-import").map(finding => finding.file);
}

function unapplied(report) {
  return report.notices.filter(notice => notice.code === "ignore-lines-not-applied" && notice.actionable === false);
}

for (const [pattern, witness] of [
  ["**/", "src"],
  ["???/", "src"],
  ["?", "x"],
  ["??", "xx"],
  ["[a-z]*/", "src"],
  ["/**/**/", "src"],
  ["/[!0-9]?*/", "src"],
]) {
  test(`F1 keeps source visible with ${JSON.stringify(pattern)}`, t => {
    const files = { ".gitignore": pattern + "\n", "src/app.js": brokenLoad, "x/app.js": brokenLoad };
    files[witness + "/app.js"] = brokenLoad;
    if (pattern === "**/") files["src/.env"] = "fixture-value";
    const report = fixture(t, files);
    assert.equal(report.status, "Needs attention");
    assert.deepEqual(brokenPaths(report), [...new Set(["src", "x", witness])].sort().map(folder => folder + "/app.js"));
    assert.equal(report.notices.some(notice => notice.code === "git-ignored-folders"), false);
    assert.deepEqual(unapplied(report).map(notice => notice.message), [
      `Broad Git ignore lines not applied to folders: ".gitignore":1 ${JSON.stringify(pattern)}.`,
    ]);
    if (pattern === "**/") {
      assert.equal(report.findings.some(finding => finding.code === "secret-files-present"), false);
      assert.ok(report.notices.some(notice => notice.code === "secret-file-ignored" && notice.message.includes("src/.env")));
    }
  });
}

test("F1 skips a broad negation but keeps literal, escaped and narrower patterns effective", t => {
  const report = fixture(t, {
    ".gitignore": [
      "go/",
      "!??/",
      "gen*/",
      "*.log",
      "a/**/gen/",
      "log*/",
      "\\!stash/",
      "\\??/",
      "!genkeep/",
    ].join("\n"),
    "go/app.js": brokenLoad,
    "gen-temp/app.js": brokenLoad,
    "build.log/app.js": brokenLoad,
    "a/nested/gen/app.js": brokenLoad,
    "log-archive/app.js": brokenLoad,
    "!stash/app.js": brokenLoad,
    "genkeep/app.js": brokenLoad,
    "xy/app.js": brokenLoad,
    "src/app.js": brokenLoad,
  });
  assert.deepEqual(brokenPaths(report), ["genkeep/app.js", "src/app.js", "xy/app.js"]);
  assert.deepEqual(unapplied(report).map(notice => notice.message), [
    'Broad Git ignore lines not applied to folders: ".gitignore":2 "!??/".',
  ]);
  assert.deepEqual(report.notices.filter(notice => notice.code === "git-ignored-folders").map(notice => notice.message), [
    "Git ignore rules excluded 6 folders: !stash, a/nested/gen, build.log, gen-temp, go, log-archive.",
  ]);
});
