"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const checker = require.resolve("../skills/audit-project-health/scripts/audit-project");
const { auditProject } = require(checker);
const { watchFileReads } = require("./support/project-reads");

function fixture(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "package-evidence-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  fs.mkdirSync(home);
  return { base, home };
}

function writeFiles(root, files) {
  for (const [relative, contents] of Object.entries(files)) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }
}

function packageFiles(dependencies, lockfile = true) {
  return {
    "README.md": "# Example",
    "package.json": JSON.stringify({ dependencies, scripts: { test: "node --test" } }),
    ...(lockfile ? { "package-lock.json": "{}" } : {}),
  };
}

function scan(t, root, home) {
  const processResult = spawnSync(process.execPath, [checker, "--path", root, "--json"], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
    encoding: "utf8", timeout: 8000,
  });
  assert.ifError(processResult.error);
  assert.equal(processResult.stderr, "");
  const report = JSON.parse(processResult.stdout);
  t.diagnostic(JSON.stringify({
    status: report.status,
    exit: processResult.status,
    stack: report.stack,
    findings: report.findings.map(({ code, severity, confidence, message }) => [code, severity, confidence, message]),
    notices: report.notices.map(({ code, message }) => [code, message]),
  }));
  assert.equal(processResult.status, 0);
  return report;
}

const missingManifest = "pwa-missing-manifest";
const missingWorker = "pwa-missing-worker";

for (const [tool, files, findings, generated] of [
  ["next-pwa", { "app/manifest.ts": "export default function manifest() { return {}; }" }, [], ["Service worker"]],
  ["next-pwa", { "app/manifest.js": "export default {};" }, [], ["Service worker"]],
  ["next-pwa", { "app/manifest.json": "{}" }, [], ["Service worker"]],
  ["next-pwa", { "public/manifest.json": "{}", ".gitignore": "public/sw.js" }, [], ["Service worker"]],
  ["next-pwa", { "public/manifest.json": "{}", "public/sw.js": "" }, [], []],
  ["next-pwa", { "src/data/manifest.ts": "export default {};" }, [missingManifest], ["Service worker"]],
  ["workbox-webpack-plugin", {}, [missingManifest], ["Service worker"]],
  ["workbox", { "public/manifest.json": "{}" }, [missingWorker], []],
  ["workbox", { "app/manifest.ts": "export default {};" }, [missingManifest, missingWorker], []],
  ["vite-plugin-pwa", {}, [], ["Web app manifest", "Service worker"]],
  ["@vite-pwa/astro", {}, [], ["Web app manifest", "Service worker"]],
  ["@vite-pwa/assets-generator", {}, [missingManifest, missingWorker], []],
  ["@serwist/next", {}, [missingManifest], ["Service worker"]],
  ["serwist", {}, [missingManifest, missingWorker], []],
  ["@ducanh2912/next-pwa", {}, [missingManifest], ["Service worker"]],
]) {
  const caseName = Object.keys(files).join(", ") || "no artifacts";
  test(`PKG-9 ${tool} with ${caseName}`, t => {
    const { home } = fixture(t);
    const root = path.join(home, "site");
    const dependencies = tool.includes("next") ? { next: "1", [tool]: "1" } : { [tool]: "1" };
    writeFiles(root, { ...packageFiles(dependencies), ...files });
    const report = scan(t, root, home);
    assert.deepEqual(report.findings.map(item => item.code).sort(), findings.toSorted());
    assert.equal(report.status, findings.length ? "Watch" : "Healthy");
    assert.equal(report.stack.includes("PWA"), ["next-pwa", "workbox", "workbox-webpack-plugin"].includes(tool));
    assert.deepEqual(report.notices.filter(item => item.code === "pwa-generated-at-build").map(item => {
      assert.equal(item.actionable, false);
      return item.message;
    }), generated.map(subject => `${subject}: generated at build time by ${tool}; not checked`));
  });
}

test("PKG-9 a nested PWA package does not enable the root checks", t => {
  const { home } = fixture(t);
  const root = path.join(home, "site");
  writeFiles(root, {
    ...packageFiles({}),
    "packages/web/package.json": JSON.stringify({ dependencies: { "@serwist/next": "1" } }),
  });
  const report = scan(t, root, home);
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.notices.map(item => item.code).sort(), ["code-coverage", "nested-packages-not-judged"]);
});

const missingMessage = "Dependencies are declared but no recognized lockfile was found.";
for (const [label, projectParts, lockParts, boundary, inRoot, expected] of [
  ["workspace npm package", ["workspace", "packages", "web"], ["workspace", "package-lock.json"], false, false, "../.."],
  ["workspace pnpm package", ["workspace", "packages", "core"], ["workspace", "pnpm-lock.yaml"], false, false, "../.."],
  ["root file wins", ["workspace", "packages", "web"], ["workspace", "pnpm-lock.yaml"], false, true, null],
  ["no parent lockfile", ["workspace", "web"], null, false, false, ""],
  ["five parent folders", ["one", "two", "three", "four", "five"], ["yarn.lock"], false, false, "../../../../.."],
  ["sixth folder is out of range", ["one", "two", "three", "four", "five", "six"], ["yarn.lock"], false, false, ""],
  ["above home is out of range", ["workspace", "web"], ["yarn.lock"], true, false, ""],
]) {
  test(`PKG-5 ${label}`, t => {
    const { base, home } = fixture(t);
    const root = path.join(home, ...projectParts);
    writeFiles(root, packageFiles({ example: "1" }, inRoot));
    if (lockParts) writeFiles(boundary ? base : home, { [path.join(...lockParts)]: "invalid fixture lockfile" });
    const report = scan(t, root, home);
    if (expected === null) {
      assert.equal(report.status, "Healthy");
      assert.deepEqual(report.findings, []);
      return;
    }
    assert.equal(report.status, "Watch");
    assert.deepEqual(report.findings.map(({ code, severity, confidence, message }) => [code, severity, confidence, message]), [
      ["missing-lockfile", expected ? "low" : "medium", expected ? "recommendation" : "likely",
        missingMessage + (expected ? ` A lockfile exists in ${expected}; if this is a workspace package, that one applies.` : "")],
    ]);
  });
}

test("PKG-5 canonicalizes a home alias and checks names without reading parent files", t => {
  const { base, home } = fixture(t);
  const root = path.join(home, "workspace", "web");
  const alias = path.join(base, "home-alias");
  fs.symlinkSync(home, alias, "junction");
  writeFiles(root, packageFiles({ example: "1" }, false));
  const lockfile = path.join(home, "yarn.lock");
  writeFiles(home, { "yarn.lock": "inert parent lockfile" });
  t.mock.method(os, "homedir", () => alias);
  const attemptedReads = [];
  watchFileReads(t, file => {
    if (path.relative(root, file).startsWith(".." + path.sep)) attemptedReads.push(file);
  });
  const report = auditProject({ path: path.join(alias, "workspace", "web") });
  assert.deepEqual(attemptedReads, []);
  assert.equal(report.status, "Watch");
  assert.equal(report.findings.find(item => item.code === "missing-lockfile")?.severity, "low");
  assert.ok(fs.existsSync(lockfile));
});
