"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { auditProject } = require("../skills/audit-project-health/scripts/audit-project");
const { fixture, manifest, put } = require("./support/round3b-project");

test("TEST-5 every always-skipped folder keeps its source out of the scan", t => {
  const skipped = [
    ".git", ".next", ".nuxt", ".svelte-kit", ".turbo", ".cache", ".parcel-cache",
    ".venv", "__pycache__", "node_modules", "DerivedData", ".idea", ".vscode",
    ".gradle", ".expo", ".angular", ".output", ".yarn", ".vite", "Pods", ".dart_tool",
  ];
  const risk = 'require("./missing");\n';
  for (const name of skipped) {
    // A nested folder without a package marker exercises SKIP_DIRS alone.
    const { root } = fixture(t, { ["sample/" + name + "/hidden.js"]: risk, "sample/control.js": risk });
    const report = auditProject({ path: root });
    assert.deepEqual(report.findings.map(({ file }) => file), ["sample/control.js"], name);
    const excluded = report.notices.find(item => item.code === "folders-not-judged");
    assert.ok(excluded?.message.includes("sample/" + name), name);
  }
});

test("TEST-5 every test path pattern discloses the test finding as such", t => {
  const paths = [
    "sample/test/item.js", "sample/tests/item.js", "sample/__tests__/item.js",
    "sample/fixture/item.js", "sample/fixtures/item.js", "sample/item.test.js", "sample/item.spec.js",
  ];
  const risk = 'require("./missing");\n';
  for (const name of paths) {
    const { root } = fixture(t, { [name]: risk, "sample/production.js": risk });
    const report = auditProject({ path: root });
    const evidence = report.findings.filter(({ code }) => code === "broken-relative-import");
    assert.equal(evidence.length, 2, name);
    assert.match(evidence.find(({ file }) => file === name).message, / \(in test code\)$/, name);
    assert.doesNotMatch(evidence.find(({ file }) => file === "sample/production.js").message, / \(in test code\)$/, name);
  }
});

test("TEST-7 each supported root lockfile satisfies dependency locking", t => {
  for (const name of ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"]) {
    const { root } = fixture(t, { "package.json": manifest({ dependencies: { example: "1" } }) });
    const hasFinding = () => auditProject({ path: root }).findings.some(item => item.code === "missing-lockfile");
    assert.equal(hasFinding(), true, name + " control");
    put(root, name, "");
    assert.equal(hasFinding(), false, name);
  }
});

test("TEST-7 every protected source folder remains judged when declared as packaging output", t => {
  const folders = ["src", "app", "lib", "electron", "public", "scripts", "test", "tests", "config", "assets"];
  for (const name of [...folders, "generated-output"]) {
    const { root } = fixture(t, {
      "package.json": manifest({ devDependencies: { electron: "1" }, build: { directories: { output: name } } }),
      "yarn.lock": "",
      [name + "/item.js"]: 'require("./missing");\n',
    });
    const report = auditProject({ path: root });
    const included = name !== "generated-output";
    assert.equal(report.findings.some(item => item.code === "broken-relative-import" && item.file === name + "/item.js"),
      included, name);
    assert.equal(report.notices.some(item => item.classification === "declared-build-output"), !included, name);
  }

  // An existing directory referenced through a parent step cannot become an exclusion.
  const { root } = fixture(t, {
    "package.json": manifest({ devDependencies: { electron: "1" }, build: { directories: { output: "ordinary/../content" } } }),
    "yarn.lock": "",
    "ordinary/marker": "",
    "content/item.js": 'require("./missing");\n',
  });
  const report = auditProject({ path: root });
  assert.ok(report.findings.some(item => item.file === "content/item.js"));
  assert.ok(report.notices.every(item => item.classification !== "declared-build-output"));
});

test("TEST-7 stack labels reflect the collected files and package signals", t => {
  const rows = [
    ["empty evidence", { "notes.txt": "" }, ["Generic"]],
    ["package only", { "package.json": manifest({}) }, ["Generic"]],
    [".js", { "app.js": "" }, ["JavaScript"]],
    [".jsx", { "app.jsx": "" }, ["JavaScript"]],
    [".mjs", { "app.mjs": "" }, ["JavaScript"]],
    [".cjs", { "app.cjs": "" }, ["JavaScript"]],
    [".ts", { "app.ts": "" }, ["TypeScript"]],
    [".tsx", { "app.tsx": "" }, ["TypeScript"]],
    [".mts", { "app.mts": "" }, ["TypeScript"]],
    [".cts", { "app.cts": "" }, ["TypeScript"]],
    ["root tsconfig", { "tsconfig.json": "{}" }, ["TypeScript"]],
    ["nested tsconfig", { "config/tsconfig.json": "{}" }, ["Generic"]],
    ["TypeScript dependency only", { "package.json": manifest({ devDependencies: { typescript: "1" } }) }, ["Generic"]],
    ["React dependency", { "package.json": manifest({ dependencies: { react: "1" } }) }, ["React"]],
    ["Next.js dependency", { "package.json": manifest({ dependencies: { next: "1" } }) }, ["Next.js"]],
    ["Next.js config", { "next.config.js": "" }, ["JavaScript", "Next.js"]],
    ["Vite dependency", { "package.json": manifest({ devDependencies: { vite: "1" } }) }, ["Vite"]],
    ["Vite config", { "vite.config.js": "" }, ["JavaScript", "Vite"]],
    ["TanStack dependency", { "package.json": manifest({ dependencies: { "@tanstack/router": "1" } }) }, ["TanStack"]],
    ["Electron dependency", { "package.json": manifest({ devDependencies: { electron: "1" } }) }, ["Electron"]],
    ["Electron script with entry", {
      "package.json": manifest({ main: "app.js", scripts: { test: "node --test", start: "electron ." } }),
      "app.js": "",
    }, ["JavaScript", "Electron"]],
    ["PWA tooling", { "package.json": manifest({ dependencies: { workbox: "1" } }) }, ["PWA"]],
    ["Python requirements alone", { "requirements.txt": "" }, ["Generic"]],
    ["Python project metadata alone", { "pyproject.toml": "" }, ["Generic"]],
    ["Python source with project metadata", { "pyproject.toml": "", "app.py": "" }, ["Python"]],
    ["stack order", {
      "app.js": "", "app.ts": "", "sample.go": "", "sample.py": "", "index.html": "",
      "package.json": manifest({ dependencies: {
        react: "1", next: "1", vite: "1", "@tanstack/router": "1", electron: "1", workbox: "1",
      } }),
    }, ["JavaScript", "TypeScript", "React", "Next.js", "Vite", "TanStack", "Electron", "PWA", "Go", "HTML", "Python"]],
  ];
  for (const [signal, files, expected] of rows) {
    const { root } = fixture(t, files);
    assert.deepEqual(auditProject({ path: root }).stack, expected, signal);
  }

  const { root } = fixture(t);
  assert.deepEqual(auditProject({ path: path.join(root, "absent") }).stack, ["Unknown"]);
});

test("TEST-7 each recognized extension reports its language name", t => {
  const languages = [
    ["Python", ["py", "pyi"]], ["Go", ["go"]], ["Rust", ["rs"]], ["Swift", ["swift"]], ["PHP", ["php"]],
    ["Java", ["java"]], ["Kotlin", ["kt", "kts"]], ["C#", ["cs"]], ["C", ["c"]], ["C/C++", ["h"]],
    ["C++", ["cc", "cpp", "cxx", "hpp"]], ["Objective-C/MATLAB", ["m"]], ["Objective-C++", ["mm"]],
    ["Dart", ["dart"]], ["Ruby", ["rb"]], ["Perl", ["pl", "pm"]], ["Lua", ["lua"]], ["R", ["r"]],
    ["Scala", ["scala"]], ["Groovy", ["groovy"]], ["Elixir", ["ex", "exs"]], ["Erlang", ["erl"]],
    ["Haskell", ["hs"]], ["Clojure", ["clj"]], ["F#", ["fs", "fsx"]], ["Julia", ["jl"]], ["Zig", ["zig"]],
    ["Shell", ["sh", "bash", "zsh", "fish"]], ["PowerShell", ["ps1"]], ["HTML", ["html", "htm"]],
    ["CSS", ["css"]], ["Sass", ["scss", "sass"]], ["Less", ["less"]], ["Vue", ["vue"]], ["Svelte", ["svelte"]],
    ["Astro", ["astro"]], ["SQL", ["sql"]],
  ];
  for (const [language, extensions] of languages) {
    for (const ext of extensions) {
      const { root } = fixture(t, { ["sample." + ext]: "sample\n" });
      const report = auditProject({ path: root });
      assert.deepEqual(report.stack, [language], "." + ext);
      const coverage = report.notices.find(item => item.code === "code-coverage");
      assert.ok(coverage.message.endsWith("not examined: " + language + "."), "." + ext);
    }
  }
});
