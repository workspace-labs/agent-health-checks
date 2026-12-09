"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { auditProject } = require("../skills/audit-project-health/scripts/audit-project");

function scan(t, source, name = "app.js") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "checker-bundle-evidence-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "README.md"), "");
  fs.writeFileSync(path.join(root, "src", name), source);
  return auditProject({ projectPath: root });
}

function bundleNotices(report) {
  return report.notices.filter(notice => notice.code === "bundled-files-not-judged");
}

function expectBundle(report, filename) {
  assert.equal(report.status, "Healthy");
  assert.deepEqual(report.findings, []);
  assert.deepEqual(bundleNotices(report), [{
    code: "bundled-files-not-judged", actionable: false,
    message: `Code rules skipped 1 bundled or minified file: src/${filename}.`,
    paths: [`src/${filename}`],
  }]);
  assert.ok(report.notices.some(notice => notice.code === "code-coverage" && notice.message.startsWith("Code rules examined 0")));
}

function expectEval(report, filename = "app.js") {
  assert.equal(report.status, "Needs attention");
  assert.deepEqual(report.findings.map(finding => [finding.code, finding.file]), [["dynamic-code-execution", `src/${filename}`]]);
  assert.deepEqual(bundleNotices(report), []);
  assert.ok(report.notices.some(notice => notice.code === "code-coverage" && notice.message.startsWith("Code rules examined 1")));
}

const run = "eval(value);";
const blob = "x".repeat(6000);
const browserifyPrelude = "function r(e,n,t){function o(i,f){if(!n[i]){if(!e[i]){";
const browserifyLookup = "e[i][0].call(p.exports,function(r){var n=e[i][1][r];return o(n||r)},p,p.exports,r,e,n,t)";

test("F2 webpack mention in a line comment leaves source under code rules", t => {
  expectBundle(scan(t, `function __webpack_require__(id) {}\n${run}`), "app.js");
  expectBundle(scan(t, run, "app.min.js"), "app.min.js");
  expectEval(scan(t, `// we removed __webpack_require__ usage\n${run}`));
});

test("F2 a long string assignment leaves source under code rules", t => {
  expectBundle(scan(t, "a=b;c(d);".repeat(670) + "\n" + run), "app.js");
  expectEval(scan(t, `const DATA = '${blob}';\n${run}`));
});

test("F2 a long comment cannot turn short executable code into a bundle", t => {
  expectEval(scan(t, `/* block comment ${blob} */ ${run}`));
  expectEval(scan(t, `// a long comment ${blob}\n${run}`));
});

test("F2 inert marker spellings in strings, template text and regular expressions stay inert", t => {
  expectEval(scan(t, `const mention = '__webpack_require__';\n${run}`));
  expectEval(scan(t, "const mention = `__webpack_require__`;\n" + run));
  expectEval(scan(t, `const pattern = /__webpack_require__/;\n${run}`));
});

test("F2 Browserify's paired signatures need to be in executable source", t => {
  const actualPrelude = "(function(){" + browserifyPrelude + "throw Error(i)}" + browserifyLookup + ";}}}return r;})();";
  expectBundle(scan(t, `${actualPrelude}\n${run}`), "app.js");
  expectEval(scan(t, `/* ${browserifyPrelude} */\nconst sample = '${browserifyLookup}';\n${run}`));
  expectEval(scan(t, `// ${browserifyPrelude}\n${browserifyLookup};\n${run}`));
});

test("F2 long template text and blank lines leave source under code rules", t => {
  expectEval(scan(t, "const data = `" + blob + "\n" + blob + "${value}`;\n" + run));
  expectEval(scan(t, " ".repeat(6000) + "\n" + run));
});

for (const filename of ["app.jsx", "app.tsx"]) {
  test(`F2 webpack mention in ${filename} text leaves source under code rules`, t => {
    expectBundle(scan(t, `const Show = () => <p>{__webpack_require__(value)}</p>;\n${run}`, filename), filename);
    expectBundle(scan(t, `const result = <View /> / __webpack_require__(value);\n${run}`, filename), filename);
    expectEval(scan(t, `const Show = () => <p>__webpack_require__</p>;\n${run}`, filename), filename);
  });

  test(`F2 long ${filename} text leaves source under code rules`, t => {
    expectBundle(scan(t, `const Show = () => <p>{(${"a=b,c(d),".repeat(700)}value)}</p>;\n${run}`, filename), filename);
    expectEval(scan(t, `const Show = () => <p>${blob}</p>;\n${run}`, filename), filename);
    expectEval(scan(t, `const Show = () => <p>${"x".repeat(66_000)}</p>;\n${run}`, filename), filename);
  });
}
