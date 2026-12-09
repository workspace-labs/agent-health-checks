"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { cli, fixture, manifest, put } = require("./support/round3b-project");

const dependency = manifest({ dependencies: { example: "1" } });
const pwa = { "package.json": manifest({ dependencies: { workbox: "1" } }), "yarn.lock": "" };
const electron = { "package.json": manifest({ devDependencies: { electron: "1" } }), "yarn.lock": "" };
const debug = "debugger;\n";
const todo = "// " + "TODO ".repeat(8);
const emptyCatch = "try { work(); } catch {}";
const broken = 'require("./missing");';

test("TEST-4 finding ranks, verdicts and exit codes are pinned by rule", async t => {
  const rows = [
    ["project-unavailable", "high", "confirmed", 1, {}, { target: "absent" }],
    ["project-root-refused", "high", "confirmed", 1, {}, { target: "home" }],
    ["unreadable-package-json", "high", "confirmed", 2, { "package.json": "" }],
    ["malformed-package-json", "high", "confirmed", 2, { "package.json": "{" }],
    ["missing-package-entry", "high", "confirmed", 2, { "package.json": manifest({ main: "absent.js" }) }],
    ["missing-package-bin", "high", "confirmed", 2, { "package.json": manifest({ bin: "absent.js" }) }],
    ["broken-relative-import", "high", "confirmed", 2, { "app.js": broken }],
    ["electron-node-integration", "high", "likely", 2, { ...electron, "app.js": windowSetting("nodeIntegration: true") }],
    ["electron-context-isolation", "high", "likely", 2, { ...electron, "app.js": windowSetting("contextIsolation: false") }],
    ["electron-web-security", "high", "likely", 2, { ...electron, "app.js": windowSetting("webSecurity: false") }],
    ["electron-sandbox-disabled", "high", "likely", 2, { ...electron, "app.js": windowSetting("sandbox: false") }],
    ["dynamic-code-execution", "high", "likely", 2, { "app.js": "eval(value);" }],
    ["secret-files-present", "high", "likely", 2, { ".env": "" }],
    ["secret-files-present", "medium", "likely", 0, { ".npmrc": "" }, { variant: "npmrc only" }],
    ["missing-lockfile", "medium", "likely", 0, { "package.json": dependency }],
    ["missing-lockfile", "low", "recommendation", 0, { "package.json": dependency },
      { variant: "parent lockfile", parentFile: "yarn.lock" }],
    ["pwa-missing-manifest", "medium", "likely", 0, { ...pwa, "public/sw.js": "" }],
    ["pwa-missing-worker", "medium", "recommendation", 0, { ...pwa, "public/manifest.json": "{}" }],
    ["empty-catch", "medium", "likely", 0, { "app.js": emptyCatch }],
    ["symlink-escape", "medium", "likely", 0, {}, { escapingLink: true }],
    ["source-not-read", "medium", "recommendation", 0, { "app.js": Buffer.from([0]) }],
    ["missing-test-script", "medium", "recommendation", 0, { "package.json": "{}" }],
    ["package-not-examined", "low", "recommendation", 0, { "package.json": "[".repeat(257) + "0" + "]".repeat(257) }],
    ["missing-readme", "low", "recommendation", 0, { "README.md": null, "app.js": "" }],
    ["code-not-examined", "low", "recommendation", 0, { "app.py": "pass" }],
    ["debug-residue", "low", "recommendation", 0, { "app.js": debug }],
    ["todo-concentration", "low", "recommendation", 0, { "app.js": todo }],
    ["large-project-files", "low", "recommendation", 0, { "figure.png": Buffer.alloc(1_048_577) }],
    ["scan-limit", "low", "recommendation", 0, { "data.txt": "x" }, { args: ["--max-files", "1"] }],
    ["metadata-limit", "low", "recommendation", 0, {
      "package.json": manifest({ dependencies: { "@capacitor/core": "1", "@capacitor/android": "1" } }),
      "capacitor.config.json": "{}",
    }, { args: ["--max-files", "1", "--max-total-bytes", "1024"] }],
    ["unreadable-entry", "low", "recommendation", 0, { "closed/item.txt": "" },
      { fault: ["readdirSync", "closed", "EACCES"] }],
    ["unreadable-directory", "low", "recommendation", 0, { "closed/item.txt": "" },
      { fault: ["readdirSync", "closed"] }],
    ["unreadable-file", "low", "recommendation", 0, { "closed.txt": "" },
      { fault: ["openSync", "closed.txt", "EACCES"] }],
    ["broken-relative-import", "low", "likely", 0, { "tests/app.js": broken }, { variant: "test code" }],
    ["empty-catch", "low", "likely", 0, { "tests/app.js": emptyCatch }, { variant: "test code" }],
    ["debug-residue", "low", "recommendation", 0, { "tests/app.js": debug }, { variant: "test code" }],
    ["todo-concentration", "low", "recommendation", 0, { "tests/app.js": todo }, { variant: "test code" }],
  ];

  for (const [code, severity, confidence, exit, files, options = {}] of rows) {
    const { variant, target, parentFile, escapingLink, fault, args = [] } = options;
    await t.test(variant ? code + " (" + variant + ")" : code, child => {
      const { root, home } = fixture(child, files);
      if (parentFile) put(home, parentFile, "");
      if (escapingLink) {
        const other = path.join(home, "other");
        fs.mkdirSync(other);
        fs.symlinkSync(other, path.join(root, "external"), "junction");
      }
      const nodeOptions = fault ? mockFilesystemError(home, root, fault) : [];
      const requested = target === "home" ? home : target ? path.join(root, target) : root;
      const result = cli(home, ["--path", requested, "--json", ...args], nodeOptions);
      assert.ifError(result.error);
      assert.equal(result.stderr, "");
      const report = JSON.parse(result.stdout);
      const finding = report.findings.find(finding => finding.code === code);
      assert.ok(finding, "found: " + report.findings.map(item => item.code).join(", "));
      assert.deepEqual([finding.severity, finding.confidence], [severity, confidence]);
      const expectedStatus = { 0: "Watch", 1: "Unavailable", 2: "Needs attention" }[exit];
      assert.equal(report.status, expectedStatus);
      assert.equal(result.status, exit);
    });
  }

  const catalogue = fs.readFileSync(path.resolve(__dirname, "../REPORT-FORMAT.md"), "utf8");
  const projectCodes = catalogue.split("## Project Checker report")[1];
  const findingCodes = [...projectCodes.matchAll(/^\| `([a-z0-9-]+)` \| [^|]+ \| ([^|]+) \| [^|]+ \| [^|]+ \|\r?$/gm)]
    .filter(([, , severity]) => severity.trim() !== "—")
    .map(([, code]) => code)
    .sort();
  assert.deepEqual([...new Set(rows.map(([code]) => code))].sort(), findingCodes);
});

function windowSetting(value) {
  return "new BrowserWindow({ webPreferences: { " + value + " } });";
}

function mockFilesystemError(home, root, [method, relative, code]) {
  const preload = put(home, "filesystem-fixture.cjs", `
    const fs = require("node:fs");
    const original = fs.${method};
    fs.${method} = (file, ...args) => {
      if (file === ${JSON.stringify(path.join(root, relative))}) {
        const error = new Error("Fixture filesystem error");
        ${code ? "error.code = " + JSON.stringify(code) + ";" : ""}
        throw error;
      }
      return original(file, ...args);
    };
  `);
  return ["--require", preload];
}
