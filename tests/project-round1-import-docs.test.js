"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

test("DOC-01 describes extensionless TypeScript lookup and the explicit JavaScript extension", () => {
  const notes = fs.readFileSync(path.join(__dirname,
    "../skills/audit-project-health/references/stack-checks.md"), "utf8");
  const rule = notes.split("\n").find(line => line.startsWith("For TypeScript importers,"));
  assert.match(rule, /JavaScript target when the import names one/);
  assert.match(rule, /without an extension.*`\.ts`.*`\.tsx`.*`index\.ts`.*bundler evidence/i);
});
