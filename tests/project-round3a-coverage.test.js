"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { auditProject } = require("../skills/audit-project-health/scripts/audit-project");

function fixture(t, files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "project-round3a-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, contents] of Object.entries({ "README.md": "Example", ...files })) {
    const absolute = path.join(root, name);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, contents);
  }
  return auditProject({ path: root });
}

const findings = (report, code) => report.findings.filter(finding => finding.code === code);
const notes = (report, code) => report.notices.filter(notice => notice.code === code);

function observe(t, label, report) {
  t.diagnostic(label + " " + JSON.stringify({
    status: report.status,
    findings: report.findings.map(({ code, severity, confidence, message, file, line }) =>
      [code, severity, confidence, message, file, line]),
    notices: report.notices.filter(({ code }) => code !== "binary-source-skipped")
      .map(({ code, message }) => [code, message]),
  }));
}

test("A1 IMP-09 SRC-03 REAL-6 checks test paths and promotes actual application imports", t => {
  const report = fixture(t, {
    "src/app.js": "require('./tests/helper');",
    "src/tests/helper.js": "eval(input); require('./inner');",
    "src/tests/inner.js": "require('./absent');",
    "tests/run.test.js": "eval(input); require('./not-there');",
    "test/only.js": "require('./not-there');",
    "src/__tests__/stub.js": "require('./not-there');",
    "deep/fixture/stub.js": "require('./not-there');",
    "deep/fixtures/stub.js": "require('./not-there');",
    "standalone.spec.ts": "require('./not-there');",
  });
  observe(t, "mixed app/test", report);
  assert.equal(report.statusKey, "attention");
  const dynamic = findings(report, "dynamic-code-execution");
  assert.deepEqual(dynamic.map(f => [f.file, f.severity, f.message.endsWith(" (in test code)")]),
    [["src/tests/helper.js", "high", false], ["tests/run.test.js", "high", true]]);
  const imports = findings(report, "broken-relative-import");
  assert.deepEqual(imports.map(f => f.file).sort(), [
    "deep/fixture/stub.js", "deep/fixtures/stub.js", "src/__tests__/stub.js", "src/tests/inner.js",
    "standalone.spec.ts", "test/only.js", "tests/run.test.js",
  ]);
  assert.equal(imports.find(f => f.file === "src/tests/inner.js").confidence, "confirmed");
  assert.ok(imports.filter(f => f.file !== "src/tests/inner.js").every(f =>
    f.severity === "low" && f.confidence !== "confirmed" && f.message.endsWith(" (in test code)")));
  assert.match(notes(report, "code-coverage")[0].message, /examined 9 JavaScript\/TypeScript files \(6 in test code\)/);
});

test("A1 separates counted findings and keeps text and protected-file controls", t => {
  const risky = "try { work(); } catch {}\n// " + "TODO ".repeat(8) +
    "\n" + "console.log('test');\n".repeat(4);
  const report = fixture(t, {
    "src/app.js": risky,
    "tests/run.js": risky,
    "fixtures/text.ts": "const snippet = 'eval(input); require(\"./missing\");';",
    "tests/.env": "SYNTHETIC=yes",
    "tests/big.txt": "x".repeat(1024 * 1024 + 1),
    "package.json": '{"dependencies":{"electron":"1"},"scripts":{"test":"node --test"}}',
    "yarn.lock": "",
    "test/electron.js": "new BrowserWindow({ webPreferences: { sandbox: false } });",
  });
  observe(t, "counted and protected evidence", report);
  for (const code of ["debug-residue", "empty-catch", "todo-concentration"]) {
    const matches = findings(report, code);
    assert.equal(matches.length, 2);
    const checked = matches.find(f => f.file === "tests/run.js");
    assert.equal(checked.severity, "low");
    assert.notEqual(checked.confidence, "confirmed");
    assert.ok(checked.message.endsWith(" (in test code)"));
    assert.ok(matches.find(f => f.file === "src/app.js"));
  }
  assert.equal(findings(report, "dynamic-code-execution").length, 0);
  assert.equal(findings(report, "secret-files-present")[0].severity, "high");
  assert.equal(findings(report, "electron-sandbox-disabled")[0].severity, "high");
  const largeFile = findings(report, "large-project-files")[0];
  assert.deepEqual([largeFile.severity, largeFile.confidence], ["low", "recommendation"]);
});

test("A4 PKG-3 scopes Electron checks to the nested package", t => {
  const setting = "new BrowserWindow({ webPreferences: { webSecurity: false } });";
  const report = fixture(t, {
    "package.json": '{"workspaces":["packages/*"],"scripts":{"test":"node --test"}}',
    "packages/desktop/package.json": '{"devDependencies":{"electron":"1"}}',
    "packages/desktop/src/app.js": setting,
    "packages/desktop-web/src/app.js": setting,
    "src/browser.js": setting,
  });
  observe(t, "nested vs root and sibling", report);
  assert.deepEqual(report.stack, ["JavaScript"]);
  assert.deepEqual(findings(report, "electron-web-security").map(f => f.file), ["packages/desktop/src/app.js"]);
  assert.ok(report.notices.some(n => n.message === "Electron rules applied to nested package packages/desktop." && n.actionable === false));
});

test("A1 test-path import noise cannot fill the finding cap ahead of app code", t => {
  const report = fixture(t, {
    "src/__tests__/many.js": Array.from({ length: 25 }, (_, i) => "require('./missing" + i + "');").join("\n"),
    "src/z-app.js": "require('./missing-app');",
  });
  const appImport = findings(report, "broken-relative-import").find(f => f.file === "src/z-app.js");
  assert.equal(appImport?.confidence, "confirmed");
  assert.equal(notes(report, "broken-import-limit").length, 1);
});

for (const [label, js, unsupported, expected] of [
  ["at 20 percent", 4, { "Page.vue": "" }, true],
  ["below 20 percent", 5, { "Page.svelte": "" }, false],
  ["50 but below 20 percent", 205, 50, true],
  ["49 and below 20 percent", 205, 49, false],
  ["all three component formats", 0, { "Page.vue": "", "Page.svelte": "", "Page.astro": "" }, true],
  ["only HTML and styles", 0, { "index.html": "<p>Hi</p>", "main.sass": "", "theme.less": "", "site.css": "" }, false],
  ["mostly Python", 1, 5, true],
]) {
  test("A5 DOC-07 REAL-8 " + label, t => {
    const sources = (count, suffix) => Object.fromEntries(Array.from({ length: count }, (_, i) => ["file" + i + suffix, ""]));
    const report = fixture(t, { ...sources(js, ".js"), ...(typeof unsupported === "number" ? sources(unsupported, ".py") : unsupported) });
    observe(t, label, report);
    assert.equal(findings(report, "code-not-examined").length, Number(expected));
    assert.equal(report.statusKey, expected ? "watch" : "healthy");
  });
}

for (const [script, files, expected] of [
  ["echo 'ok && node --test'; true && : || exit 0", {}, /only.*echo|only.*placeholder/i],
  ["node test/run.js", {}, /test\/run\.js/],
  ["node --test tests", {}, /tests/],
  ["node --require ./config/setup.js test/run.js", {}, /test\/run\.js/],
  ["vitest run spec", {}, /spec/],
  ["node --test tests", { "tests/run.js": "" }, false],
  ["node test/run.js", { "test/run.js": "" }, false],
  ["node --test 'test/*.test.js'", {}, false],
  ["npm -w packages/tool test", {}, false],
  ["turbo run test", {}, false],
  ["nx run-many -t test", {}, false],
  ["lerna run test", {}, false],
  ["echo start && node --test", {}, false],
  ["tsc --outDir build && node build/test.js", {}, false],
  ["node --test", {}, false],
]) {
  test("A6 PKG-6 " + script, t => {
    const report = fixture(t, { "package.json": JSON.stringify({ scripts: { test: script } }), ...files });
    observe(t, script, report);
    const observed = findings(report, "missing-test-script");
    if (expected) {
      assert.equal(observed.length, 1);
      assert.match(observed[0].message, expected);
    } else assert.deepEqual(observed, []);
  });
}
