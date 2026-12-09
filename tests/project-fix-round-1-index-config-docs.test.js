"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { auditProject } = require("../skills/audit-project-health/scripts/audit-project");

function project(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "project-fix-round-1-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, contents] of Object.entries({ "README.md": "", ...files })) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }
  return root;
}

function protectedProject(t, files = {}) {
  return project(t, {
    ".git/HEAD": "ref: refs/heads/main\n",
    ".gitignore": ".env\n",
    ".env": "SYNTHETIC_VALUE=fixture\n",
    ...files,
  });
}

test("F3 a real .git folder with no index leaves an ignored .env untracked", t => {
  const report = auditProject({ path: protectedProject(t) });
  assert.equal(report.status, "Healthy");
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.notices.filter(notice => notice.code === "secret-file-ignored"), [{
    code: "secret-file-ignored", actionable: false,
    message: "1 protected file ignored by Git and not tracked; contents were not read: .env.",
    paths: [".env"],
  }]);
  assert.doesNotMatch(JSON.stringify(report), /SYNTHETIC_VALUE/);
});

test("F3 an index directory keeps the protected-file finding", t => {
  const report = auditProject({ path: protectedProject(t, { ".git/index/entry": "" }) });
  assert.equal(report.status, "Needs attention");
  assert.deepEqual(report.findings.map(finding => [finding.code, finding.severity]), [["secret-files-present", "high"]]);
  assert.ok(!report.notices.some(notice => notice.code === "secret-file-ignored"));
});

test("F3 a dangling index link does not prove the protected file is untracked", { skip: process.platform === "win32" }, t => {
  const root = protectedProject(t);
  fs.symlinkSync("missing-target", path.join(root, ".git/index"));
  const report = auditProject({ path: root });
  assert.equal(report.status, "Needs attention");
  assert.deepEqual(report.findings.map(finding => [finding.code, finding.severity]), [["secret-files-present", "high"]]);
  assert.ok(!report.notices.some(notice => notice.code === "secret-file-ignored"));
});

function missingInOutput(t, outDir, folder) {
  return auditProject({ path: project(t, {
    "tsconfig.json": JSON.stringify({ compilerOptions: { outDir } }),
    "bootstrap.js": `require('./${folder}/missing.js');\n`,
    "package.json": JSON.stringify({ main: `${folder}/missing.js`, scripts: { test: "node --test" } }),
  }) });
}

for (const [outDir, folder] of [["./src", "src"], ["src", "src"], ["app", "app"], [".", "src"]]) {
  test(`F6 outDir ${JSON.stringify(outDir)} keeps missing source imports and entries confirmed`, t => {
    const report = missingInOutput(t, outDir, folder);
    assert.equal(report.status, "Needs attention");
    assert.deepEqual(report.findings.map(finding => [finding.code, finding.confidence]), [
      ["broken-relative-import", "confirmed"],
      ["missing-package-entry", "confirmed"],
    ]);
    assert.ok(!report.notices.some(notice => ["import-not-built", "package-entry-not-built"].includes(notice.code)));
  });
}

test("F6 outDir lib still identifies an unbuilt import and package entry", t => {
  const report = missingInOutput(t, "lib", "lib");
  assert.equal(report.status, "Healthy");
  assert.deepEqual(report.findings, []);
  assert.ok(report.notices.some(notice => notice.code === "import-not-built" && notice.message.includes("into lib/")));
  assert.ok(report.notices.some(notice => notice.code === "package-entry-not-built"));
});

for (const relative of ["../CHANGELOG.md", "../skills/audit-project-health/references/stack-checks.md"]) {
  test(`F5 ${path.basename(relative)} records both accepted limits`, () => {
    const text = fs.readFileSync(path.resolve(__dirname, relative), "utf8");
    const section = relative.endsWith("CHANGELOG.md")
      ? text.split("## [0.14.0]")[1].split("\n## ")[0] : text;
    assert.match(section, /does not track scope for `self`/);
    assert.match(section, /`const self = this` in a function.*top-level `self\.eval\(code\)`.*same file/);
    assert.match(section, /JSX text only in `\.jsx` and `\.tsx` files/);
    assert.match(section, /JSX tags in a `\.js` file can still be counted as code/);
  });
}
