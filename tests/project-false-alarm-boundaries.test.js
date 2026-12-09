"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { auditProject } = require("../skills/audit-project-health/scripts/audit-project");
const { watchFileReads } = require("./support/project-reads");

function fixture(t, files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "project-boundaries-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [relative, contents] of Object.entries({ "README.md": "", ...files })) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }
  return root;
}

function notices(report, code) {
  return report.notices.filter(notice => notice.code === code && notice.actionable === false).map(notice => notice.message);
}

function brokenPaths(report) {
  return report.findings.filter(finding => finding.code === "broken-relative-import").map(finding => finding.file).sort();
}

const brokenLoad = "require('./missing');\n";

test("LIM-7: Git globs, anchoring and last-match negation affect folders, while matching files stay checked", t => {
  const root = fixture(t, {
    ".gitignore": [
      "# generated folders",
      "cache-[ab]?/   ",
      "lib/**/scratch/",
      "**/staging/",
      "spaced/  ",
      "\\#generated/",
      "\\!generated/",
      "tail\\ folder/",
      "/rooted/",
      "scratch/",
      "!scratch/keep.js",
      "kept/",
      "!kept/",
      "*.js",
    ].join("\n"),
    "deep/cache-a1/code.js": brokenLoad,
    "deep/cache-c1/code.js": brokenLoad,
    "lib/scratch/code.js": brokenLoad,
    "lib/sub/scratch/code.js": brokenLoad,
    "deep/staging/code.js": brokenLoad,
    "spaced/code.js": brokenLoad,
    "#generated/code.js": brokenLoad,
    "!generated/code.js": brokenLoad,
    "tail folder/code.js": brokenLoad,
    "rooted/code.js": brokenLoad,
    "deep/rooted/code.js": brokenLoad,
    "scratch/keep.js": brokenLoad,
    "kept/code.js": brokenLoad,
  });
  const report = auditProject({ path: root });
  assert.deepEqual(brokenPaths(report), ["deep/cache-c1/code.js", "deep/rooted/code.js", "kept/code.js"]);
  assert.deepEqual(notices(report, "git-ignored-folders"), [
    "Git ignore rules excluded 10 folders: !generated, #generated, deep/cache-a1, deep/staging, lib/scratch, lib/sub/scratch, rooted, scratch, spaced, tail folder.",
  ]);
});

test("LIM-7: broad wildcard exceptions leave source checked and disclose every unapplied line", t => {
  const root = fixture(t, {
    ".gitignore": "*\n/*\n**\n*/\n!/src/\n",
    "src/code.js": brokenLoad,
    "archive/code.js": brokenLoad,
  });
  const report = auditProject({ path: root });
  assert.deepEqual(brokenPaths(report), ["archive/code.js", "src/code.js"]);
  assert.deepEqual(notices(report, "git-ignored-folders"), []);
  const listed = notices(report, "ignore-lines-not-applied").join("\n");
  for (const pattern of ["*", "/*", "**", "*/"]) assert.ok(listed.includes(JSON.stringify(pattern)));
});

test("REAL-2: negating a file template does not reinclude archived sources", t => {
  const root = fixture(t, {
    ".gitignore": "delivery/\n.env\n.env.*\n!.env.example\n",
    "delivery/old/src/code.cjs": brokenLoad + "eval(input);",
    "src/code.js": "export const current = true;",
  });
  const report = auditProject({ path: root });
  assert.equal(report.status, "Healthy");
  assert.deepEqual(notices(report, "git-ignored-folders"), ["Git ignore rules excluded 1 folder: delivery."]);
});

test("REAL-3: root path patterns, info/exclude and nested ignore files work in source order", t => {
  const root = fixture(t, {
    ".git/info/exclude": "/docs/decisions/\nextras/\n",
    ".gitignore": "docs/previews/\n!extras/\n",
    "native/.gitignore": "generated/\n/local/\n",
    "native/app/.gitignore": "!generated/\n",
    "native/tools/generated/code.js": brokenLoad,
    "native/local/code.js": brokenLoad,
    "native/app/generated/code.js": brokenLoad,
    "native/app/local/code.js": brokenLoad,
    "docs/previews/code.js": brokenLoad,
    "docs/decisions/code.js": brokenLoad,
    "extras/code.js": brokenLoad,
  });
  const report = auditProject({ path: root });
  assert.deepEqual(brokenPaths(report), ["extras/code.js", "native/app/generated/code.js", "native/app/local/code.js"]);
  assert.deepEqual(notices(report, "git-ignored-folders"), [
    "Git ignore rules excluded 4 folders: docs/decisions, docs/previews, native/local, native/tools/generated.",
  ]);
});

test("REAL-3: only the first 20 excluded Git folders appear in path order", t => {
  const folders = Array.from({ length: 22 }, (_, index) => "scratch-" + String(index).padStart(2, "0"));
  const files = { ".gitignore": "/scratch-*/\n" };
  for (const folder of folders.toReversed()) files[folder + "/code.js"] = brokenLoad;
  const report = auditProject({ path: fixture(t, files) });
  assert.equal(report.status, "Healthy");
  assert.deepEqual(notices(report, "git-ignored-folders"), [
    "Git ignore rules excluded 22 folders: " + folders.slice(0, 20).join(", ") + ", and 2 more.",
  ]);
});

test("REAL-3: a linked nested ignore file cannot exclude source", { skip: process.platform === "win32" }, t => {
  const outside = fixture(t, { ignore: "generated/\n" });
  const root = fixture(t, { "nested/generated/code.js": brokenLoad });
  fs.symlinkSync(path.join(outside, "ignore"), path.join(root, "nested", ".gitignore"), "file");
  const report = auditProject({ path: root });
  assert.deepEqual(brokenPaths(report), ["nested/generated/code.js"]);
  assert.deepEqual(notices(report, "git-ignored-folders"), []);
});

test("REAL-3: an unread regular ignore file cannot prove a folder remains excluded", t => {
  const root = fixture(t, {
    ".gitignore": "generated/\n",
    "deep/.gitignore": "!generated/\n" + "#".repeat(200),
    "deep/generated/code.js": brokenLoad,
    "other/generated/code.js": brokenLoad,
  });
  const report = auditProject({ path: root, limits: { maxFileBytes: 128 } });
  assert.deepEqual(brokenPaths(report), ["deep/generated/code.js"]);
  assert.ok(report.notices.some(notice => notice.code === "oversized-text" && notice.message.includes("deep/.gitignore")));
  assert.deepEqual(notices(report, "git-ignored-folders"), ["Git ignore rules excluded 1 folder: other/generated."]);
});

test("REAL-3: artifact readers do not peek beneath an excluded nested folder", t => {
  const generated = "android/app/src/main/assets/capacitor.config.json";
  const root = fixture(t, {
    "android/.gitignore": "app/\n",
    "package.json": '{"dependencies":{"@capacitor/android":"1","@capacitor/core":"1"},"scripts":{"test":"node --test"}}',
    "capacitor.config.json": '{"appId":"test.app"}',
    [generated]: '{"appId":"test.app"}',
  });
  const reads = [];
  watchFileReads(t, file => reads.push(file));
  const report = auditProject({ path: root });
  assert.ok(!reads.some(file => file.endsWith(path.join(...generated.split("/")))));
  assert.deepEqual(notices(report, "git-ignored-folders"), ["Git ignore rules excluded 1 folder: android/app."]);
});

test("DOC-08: ignore patterns exclude nested outputs without requiring package markers", t => {
  const root = fixture(t, {
    ".gitignore": "dist\nbuild/\n",
    "client/dist/assets/bundle.js": "eval(source);",
    "server/build/start.js": "eval(source);",
    "src/site.js": "export const site = true;",
  });
  const report = auditProject({ path: root });
  assert.equal(report.status, "Healthy");
  assert.deepEqual(notices(report, "git-ignored-folders"), [
    "Git ignore rules excluded 2 folders: client/dist, server/build.",
  ]);
});

test("LIM-6: known tool folders and proven app bundles are skipped at every depth", t => {
  const folders = [".gradle", ".expo", ".angular", ".output", ".yarn", ".vite", "Pods", ".dart_tool"];
  const files = { "nested/Packed.app/Contents/Info.plist": "", "nested/Packed.app/Contents/bundle.js": brokenLoad,
    "nested/Source.app/code.js": brokenLoad };
  for (const folder of folders) files["nested/" + folder + "/code.js"] = brokenLoad;
  const report = auditProject({ path: fixture(t, files) });
  assert.deepEqual(brokenPaths(report), ["nested/Source.app/code.js"]);
  assert.deepEqual(notices(report, "folders-not-judged"), [
    "Code rules excluded 9 folders: " + [...folders, "Packed.app"].sort().map(folder => "nested/" + folder).join(", ") + ".",
  ]);
});

test("PKG-4: manifest-backed nested output is skipped without excluding similarly named source", t => {
  const root = fixture(t, {
    "apps/web/package.json": '{"main":"dist/bundle.js"}',
    "apps/web/dist/bundle.js": "eval(code);",
    "modules/client/build.gradle": "",
    "modules/client/build/export.js": brokenLoad,
    "modules/tools/build.gradle.kts": "",
    "modules/tools/target/export.js": brokenLoad,
    "src/build/own.js": brokenLoad,
    "src/vendor/own.js": brokenLoad,
  });
  const report = auditProject({ path: root });
  assert.deepEqual(brokenPaths(report), ["src/build/own.js", "src/vendor/own.js"]);
  assert.ok(!report.findings.some(finding => finding.code === "dynamic-code-execution"));
  assert.deepEqual(notices(report, "folders-not-judged"), [
    "Code rules excluded 3 folders: apps/web/dist, modules/client/build, modules/tools/target.",
  ]);
});

test("SRC-11: minified and webpack source is labelled and remains outside code coverage", t => {
  const root = fixture(t, {
    "public/lib/code.min.js": "eval(input);",
    "public/lib/webpack.js": "function __webpack_require__(id) {}\n" + brokenLoad,
    "public/lib/tight.js": "eval(input);" + " ".repeat(5000),
    "src/control.js": "void 0;",
  });
  const report = auditProject({ path: root });
  assert.equal(report.status, "Healthy");
  assert.deepEqual(notices(report, "bundled-files-not-judged"), [
    "Code rules skipped 3 bundled or minified files: public/lib/code.min.js, public/lib/tight.js, public/lib/webpack.js.",
  ]);
  assert.match(notices(report, "code-coverage")[0], /examined 1 JavaScript/);
});

test("SRC-11: short lines and a near-match minified filename still receive code checks", t => {
  const root = fixture(t, {
    "public/lib/limit.js": brokenLoad.padStart(5001),
    "public/lib/mineral.js": brokenLoad,
    "src/vendor/own.js": brokenLoad,
  });
  const report = auditProject({ path: root });
  assert.deepEqual(brokenPaths(report), ["public/lib/limit.js", "public/lib/mineral.js", "src/vendor/own.js"]);
});

test("SRC-11: notices name every bundled source even after the tenth", t => {
  const names = Array.from({ length: 12 }, (_, index) => "public/asset-" + index + ".min.js");
  const root = fixture(t, Object.fromEntries(names.map(name => [name, "eval(input)"])));
  const report = auditProject({ path: root });
  assert.equal(report.status, "Healthy");
  const named = notices(report, "bundled-files-not-judged").join("\n");
  for (const name of names) assert.ok(named.includes(name));
});

test("IMP-07: browserify's exact internal loader does not crowd out a real missing import", t => {
  const prelude = "(function(){function r(e,n,t){function o(i,f){if(!n[i]){if(!e[i]){var c=\"function\"==typeof require&&require;if(!f&&c)return c(i,!0);if(u)return u(i,!0);var a=new Error(\"Cannot find module '\"+i+\"'\");throw a.code=\"MODULE_NOT_FOUND\",a}var p=n[i]={exports:{}};e[i][0].call(p.exports,function(r){var n=e[i][1][r];return o(n||r)},p,p.exports,r,e,n,t)}return n[i].exports}for(var u=\"function\"==typeof require&&require,i=0;i<t.length;i++)o(t[i]);return o}return r})()({";
  const internal = Array.from({ length: 25 }, (_, index) => "require('./part-" + index + "');").join("\n");
  const root = fixture(t, {
    "public/readable-bundle.js": prelude + "1:[function(require,module,exports){\n" + internal + "\n},{}]},{},[1]);",
    "public/ordinary-wrapper.js": "(function(){function r(e,n,t){ require('./ordinary-error'); } return r; })();",
    "src/control.js": "require('./actual-typo');",
  });
  const report = auditProject({ path: root });
  assert.deepEqual(brokenPaths(report), ["public/ordinary-wrapper.js", "src/control.js"]);
  assert.deepEqual(notices(report, "bundled-files-not-judged"), [
    "Code rules skipped 1 bundled or minified file: public/readable-bundle.js.",
  ]);
  assert.deepEqual(notices(report, "broken-import-limit"), []);
});
