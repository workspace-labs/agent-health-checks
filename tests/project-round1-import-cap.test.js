"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { auditProject } = require("../skills/audit-project-health/scripts/audit-project");

test("REAL-5 import overflow prioritizes source and entry folders and counts only complete files", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "project-import-cap-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const priority = ["app/app.js", "launch/main.js", "lib/store.js", "src/view.js", "tools/cli.js"];
  const files = {
    "README.md": "",
    "package.json": JSON.stringify({
      main: "launch/main.js", bin: { fixture: "tools/cli.js" }, scripts: { test: "node --test" },
    }),
    "archive/demo.js": Array.from({ length: 25 }, (_, index) => `require('./demo-${index}');`).join("\n"),
    "zzz/unreached.js": "require('./also-missing');",
    ...Object.fromEntries(priority.map(name => [name, "require('./application-miss');"])),
  };
  for (const [relative, source] of Object.entries(files)) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
  }

  const report = auditProject({ projectPath: root });
  const broken = report.findings.filter(finding => finding.code === "broken-relative-import");
  assert.equal(broken.length, 24);
  assert.deepEqual([...new Set(broken.map(finding => finding.file))], [
    "app/app.js", "archive/demo.js", "launch/main.js", "lib/store.js", "src/view.js", "tools/cli.js",
  ]);
  assert.ok(report.notices.some(notice =>
    notice.code === "broken-import-limit" && notice.message === "Showing 24 broken relative imports. More exist."));
  assert.ok(report.notices.some(notice =>
    notice.code === "code-coverage" && notice.message ===
    "Code rules examined 5 JavaScript/TypeScript files. Other languages seen but not examined: none."));
});
