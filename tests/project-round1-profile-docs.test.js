"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

for (const relative of ["../README.md", "../skills/audit-project-health/SKILL.md"]) {
  test(`DOC-02 ${path.basename(relative)} states who should use the workspace profile`, () => {
    const docs = fs.readFileSync(path.join(__dirname, relative), "utf8");
    const profile = docs.split("\n").find(line => line.includes("--profile workspace"));
    assert.match(profile, /owner.s app layout/);
    assert.match(profile, /unrelated to package-manager workspaces/);
    assert.match(profile, /Use it only when the person asks for it by name/);
  });
}
