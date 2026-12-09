"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { auditProject } = require(process.env.PROJECT_DOCTOR_READING_MODULE ||
  "../skills/audit-project-health/scripts/audit-project");

function fixture(t, files, fields = {}) {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), "checker-imports-"));
  const root = path.join(outer, "project");
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));
  for (const [name, body] of Object.entries({ "README.md": "", "package-lock.json": "{}",
    "package.json": JSON.stringify({ scripts: { test: "node --test" }, ...fields }), ...files })) {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body);
  }
  return root;
}

function check(root, broken = [], notices = {}) {
  const report = auditProject({ projectPath: root });
  assert.deepEqual(report.findings.filter(f => f.code === "broken-relative-import").map(f => f.message).sort(),
    broken.map(spec => `Relative import does not resolve: ${spec}`).sort());
  for (const [code, messages] of Object.entries(notices)) {
    assert.deepEqual(report.notices.filter(n => n.code === code).map(n => n.message).sort(), messages.slice().sort());
    assert.ok(report.notices.filter(n => n.code === code).every(n => n.actionable === false));
  }
  return report;
}

test("IMP-03 checks relative literal forms after decoding and leaves dot-starting packages alone", t => {
  const root = fixture(t, { "src/main.cjs": ["require('.prisma/client');", "require('.utility');", "require('.');",
    "require('..');", String.raw`require('\x2e/gone');`, "require('../missing');"].join("\n") });
  check(root, [".", "..", String.raw`\x2e/gone`, "../missing"]);
});

for (const [label, configs, fields] of [
  ["React Native", {}, { dependencies: { "react-native": "1" } }],
  ["Next with allowJs", { "tsconfig.json": '{ "compilerOptions": { "allowJs": true, }, }' }, { dependencies: { next: "1" } }],
  ["Vite JSX", {}, { devDependencies: { vite: "1" } }],
  ["allowJs config", { "tsconfig.json": '{ "compilerOptions": { "allowJs": true } }' }, {}],
  ["bundler JS config", { "jsconfig.json": '{ "compilerOptions": { "moduleResolution": "bundler" } }' }, {}],
]) {
  test(`IMP-02 DOC-01 ${label} resolves extensionless JavaScript imports only`, t => {
    const root = fixture(t, { ...configs, "src/main.jsx": ["import './Board';", "import './model';",
      "import './widgets';", "import './named.js';"].join("\n"), "src/Board.tsx": "", "src/model.ts": "",
    "src/widgets/index.ts": "", "src/named.ts": "" }, fields);
    check(root, ["./named.js"]);
  });
}

test("IMP-02 DOC-01 a plain Node project with TypeScript tooling retains its missing import", t => {
  const root = fixture(t, { "src/main.cjs": "require('./rates');", "src/rates.ts": "",
    "tsconfig.json": '{ "include": ["src/**/*"] }' }, { devDependencies: { typescript: "1" } });
  check(root, ["./rates"]);
});

test("IMP-01 config inheritance uses paths relative to their declaration and preserves JSONC glob strings", t => {
  const root = fixture(t, {
    "tsconfig.json": '{ "extends": "./config/base", /* note */ "include": ["src/**/*"], }',
    "config/base.json": '{ "extends": "./nested.json", "compilerOptions": { "noEmit": true } }',
    "config/nested.json": '{ // roots\n "compilerOptions": { "rootDirs": ["../src", "../generated",], }, }',
    "src/routes/page.ts": "import './$types';\nimport './lost.template';",
    "generated/routes/$types.d.ts": "",
  });
  check(root, ["./lost.template"]);
});

test("IMP-01 mirrors against the most specific root, even when it has a one-letter name", t => {
  const root = fixture(t, { "tsconfig.json": '{"compilerOptions":{"rootDirs":[".","a","generated"]}}',
    "a/page.ts": "import './routed';", "generated/routed.d.ts": "" });
  check(root);
});

for (const [label, configFiles] of [
  ["absent mirror", { "tsconfig.json": '{"compilerOptions":{"rootDirs":["src","generated"]}}' }],
  ["absent extends", { "tsconfig.json": '{"extends":"./missing.json"}' }],
  ["skipped extends", { "tsconfig.json": '{"extends":"./.svelte-kit/tsconfig.json"}',
    ".svelte-kit/tsconfig.json": '{"compilerOptions":{"rootDirs":["..","types"]}}' }],
  ["malformed extends", { "tsconfig.json": '{"extends":"./base.json"}', "base.json": "{invalid}" }],
  ["outside extends", { "tsconfig.json": '{"extends":"../base.json"}', "../base.json": "{}" }],
  ["extends cycle", { "tsconfig.json": '{"extends":"./tsconfig.json"}' }],
  ["too many steps", { "tsconfig.json": '{"extends":"./step1.json"}', ...Object.fromEntries(
    Array.from({ length: 6 }, (_, i) => [`step${i + 1}.json`, i === 5 ? "{}" : JSON.stringify({ extends: `./step${i + 2}.json` })])) }],
]) {
  test(`IMP-01 ${label} gives insufficient evidence, while a local match still resolves`, t => {
    const root = fixture(t, { ...configFiles, "src/page.ts": "import './$types';\nimport './present';", "src/present.ts": "" });
    check(root, [], { "import-not-checked": ["Could not check relative import ./$types in src/page.ts."] });
  });
}

for (const [label, configFiles] of [
  ["plain", {}],
  ["package extends", { "tsconfig.json": '{"extends":"@tsconfig/node20/tsconfig.json"}' }],
  ["present but empty mirror", { "tsconfig.json": '{"compilerOptions":{"rootDirs":["src","generated"]}}', "generated/.keep": "" }],
]) {
  test(`IMP-01 ${label} does not exempt ./$types or other genuine misses`, t => {
    const root = fixture(t, { ...configFiles, "src/page.ts": "import './$types';\nimport './lost.template';" });
    check(root, ["./$types", "./lost.template"]);
  });
}

test("IMP-04 React Native and Expo platform and image variants are recognized, excluding test siblings", t => {
  const root = fixture(t, { "main.js": ["import './Card';", "import './List.js';", "import './Form';", "import './Web';",
    "import './marker.png';", "import './map.jpg';", "import './badge.gif';", "import './photo.webp';",
    "import './Button.js';"].join("\n"), "Card.ios.tsx": "", "List.android.js": "", "Form.native.js": "", "Web.web.jsx": "",
  "marker@1.5x.png": "", "map@2x.jpg": "", "badge@3x.gif": "", "photo@4x.webp": "", "Button.test.js": "" },
  { dependencies: { expo: "1" } });
  check(root, ["./Button.js"]);
});

test("IMP-04 Vue CLI recognizes implicit .vue filenames", t => {
  const root = fixture(t, { "main.js": "import './Shell';", "Shell.vue": "" }, { devDependencies: { "@vue/cli-service": "1" } });
  check(root);
});

test("IMP-04 Vite plus Vue does not implicitly resolve a .vue filename or platform suffix", t => {
  const root = fixture(t, { "main.js": "import './Shell';\nimport './Card';", "Shell.vue": "", "Card.ios.js": "" },
    { dependencies: { vue: "1" }, devDependencies: { vite: "1" } });
  check(root, ["./Shell", "./Card"]);
});

test("REAL-4 createRequire rooted elsewhere marks requires unverified and leaves imports checked", t => {
  const root = fixture(t, { "tools/read.mjs": ["import { createRequire } from 'node:module';",
    "const require = createRequire(process.cwd() + '/package.json');", "require('./settings.cjs');", "import './gone';"].join("\n"),
  "settings.cjs": "" });
  check(root, ["./gone"], { "import-not-checked": ["Could not check relative import ./settings.cjs in tools/read.mjs."] });
});

test("REAL-4 file anchors and a commented reanchor retain checked require calls", t => {
  const root = fixture(t, { "tools/meta.mjs": "const require = createRequire(import /* origin */ .meta.url); require('./meta-gone');",
    "tools/filename.cjs": "const require = createRequire(__filename); require('./filename-gone');",
    "tools/comment.cjs": "// const require = createRequire(other);\nrequire('./comment-gone');" });
  check(root, ["./meta-gone", "./filename-gone", "./comment-gone"]);
});

test("IMP-05 PKG-2 missing output and modules produce one import notice per first missing output folder", t => {
  const root = fixture(t, { ".gitignore": "generated/prisma/\n", "generated/.keep": "", "src/main.cjs": [
    "require('../dist/cli.js');", "require('../dist/report.js');", "require('..');", "require('../dits/cli.js');",
    "require('./node_modules/pkg/file.js');", "require('../generated/prisma/client');", "require('../out/sub/missing');",
  ].join("\n"), "out/.keep": "" }, { main: "dist/cli.js" });
  check(root, ["../dits/cli.js", "../out/sub/missing"], { "import-not-built": [
    "3 relative imports point into dist/, which is not built or installed yet; cannot confirm. First: src/main.cjs:1.",
    "1 relative import points into src/node_modules/, which is not built or installed yet; cannot confirm. First: src/main.cjs:5.",
    "1 relative import points into generated/prisma/, which is not built or installed yet; cannot confirm. First: src/main.cjs:6.",
  ] });
});

test("PKG-1 missing TypeScript outDir and an entry naming an output folder itself are unbuilt", t => {
  const root = fixture(t, { "tsconfig.json": '{ "compilerOptions": { "outDir": "compiled" } }' },
    { main: "compiled/run.js", bin: "dist" });
  const report = check(root, [], { "package-entry-not-built": ["2 package entries awaiting build output: compiled/run.js, dist."] });
  assert.deepEqual(report.findings, []);
});

test("PKG-1 explicit dotted output directories are unbuilt but ignored filenames can still be missing", t => {
  const root = fixture(t, { ".gitignore": "build.output/\n*.js\n", "src/entry.js": "require('./gone.js');" },
    { main: "build.output", bin: "bin/gone.js" });
  const report = check(root, ["./gone.js"], { "package-entry-not-built": ["package.json main entry build.output: not built yet, cannot confirm."] });
  assert.deepEqual(report.findings.filter(f => f.code === "missing-package-bin").map(f => f.confidence), ["confirmed"]);
});

test("IMP-08 SAFE-4 a refused candidate is still unverified with a missing output package fallback",
  { skip: process.platform === "win32" }, t => {
    const root = fixture(t, { "src/app.cjs": "require('./nested');", "src/nested/package.json": '{"main":"dist/run.js"}', "../outside.js": "" });
    fs.symlinkSync("../../outside.js", path.join(root, "src/nested.js"));
    check(root, [], { "import-not-built": [], "import-not-checked": ["Could not check relative import ./nested in src/app.cjs."] });
  });

test("IMP-05 PKG-1 PKG-2 real missing imports and entries in present output or typo folders remain confirmed", t => {
  const root = fixture(t, { "dist/.keep": "", "src/main.cjs": "require('../dist/clii.js');\nrequire('../dits/cli.js');" },
    { main: "sr/index.js", bin: "dist/clii.js" });
  const report = check(root, ["../dist/clii.js", "../dits/cli.js"], { "import-not-built": [], "package-entry-not-built": [] });
  assert.deepEqual(report.findings.filter(f => /^missing-package/.test(f.code)).map(f => [f.code, f.confidence]).sort(),
    [["missing-package-bin", "confirmed"], ["missing-package-entry", "confirmed"]]);
});

test("IMP-05 an ignored output directory that exists still exposes missing extensionless imports", t => {
  const root = fixture(t, { ".gitignore": "dist/\n", "dist/.keep": "",
    "src/main.cjs": "require('../dist/gone');\nrequire('../dist/dits/run');" });
  check(root, ["../dist/gone", "../dist/dits/run"], { "import-not-built": [] });
});

test("IMP-06 only verifies single-statement try guards and same-path existsSync guards", t => {
  const root = fixture(t, { "main.mjs": ["let local;", "try { local = require('./local'); } catch {}",
    "try { local = (await import('./plugin.mjs')).default; } catch (error) {}",
    "if (fs.existsSync('./extra')) require('./extra');", "if (fs.existsSync('./config')) {", "  require('./config');", "}",
    "try { log(); require('./broad'); } catch {}", "if (fs.existsSync('./other')) require('./no-match');",
    "try { require('./no-catch'); } finally {}", "const example = \"if (existsSync('./text'))\"; require('./text');",
  ].join("\n") });
  check(root, ["./broad", "./no-match", "./no-catch", "./text"], { "import-optional-absent": ["./local", "./plugin.mjs", "./extra", "./config"]
    .map(spec => `Optional import ${spec} in main.mjs is absent (guarded load).`) });
});

test("IMP-06 positive conjunctions and a guarded block can prove an optional load", t => {
  const root = fixture(t, { "main.cjs": ["if (ready && fs.existsSync('./first')) { other(); require('./first'); }",
    "if (fs.existsSync('./second') && ready) {", "  other(); require('./second');", "}",
    "if (ready || fs.existsSync('./or')) { require('./or'); }", "if (!fs.existsSync('./opposite')) require('./opposite');",
    "if (fs.existsSync('./after')) other(); require('./after');", "if (fs.existsSync('./else')) other(); else require('./else');",
    "if (fs.existsSync('./distant')) {", "  other();", "  require('./distant');", "}",
  ].join("\n") });
  check(root, ["./or", "./opposite", "./after", "./else", "./distant"], { "import-optional-absent": ["./first", "./second"]
    .map(spec => `Optional import ${spec} in main.cjs is absent (guarded load).`) });
});

test("IMP-06 the condition must check the same path and sit no more than one line before the load", t => {
  const root = fixture(t, { "main.cjs": ["if (", "  fs.existsSync('./multi')", ") require('./multi');",
    "if (fs.existsSync(path.join(__dirname, './joined'))) require('./joined');",
    "if (existsSync('./different' + suffix)) require('./different');"].join("\n") });
  check(root, ["./different"], { "import-optional-absent": ["./multi", "./joined"]
    .map(spec => `Optional import ${spec} in main.cjs is absent (guarded load).`) });
});

test("IMP-10 catch blocks and import attributes leave later division and regex in context", t => {
  const root = fixture(t, { "main.mjs": ["import data from './data.json' with { type: 'json' };", "try {} catch {}",
    "const half = (data.count + 1) / 2;", "// require('./comment');", "/* import './block'; */",
    "try {} catch {}", String.raw`/from ".\/regex"/.test(value);`, "import('./gone');"].join("\n"), "data.json": "{}" });
  check(root, ["./gone"]);
});

for (const [label, sourceEnding, endings, fields] of [
  ["TypeScript", ".ts", [".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".json"], {}],
  ["plain JavaScript", ".js", [".js", ".jsx", ".mjs", ".cjs", ".json"], {}],
  ["bundler JavaScript", ".js", [".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".json"], { dependencies: { vite: "1" } }],
]) {
  for (const ending of endings) {
    test(`TEST-2 ${label} resolves extensionless file and index imports for ${ending}`, t => {
      const root = fixture(t, { [`src/main${sourceEnding}`]: "import './single';\nimport './folder';",
        [`src/single${ending}`]: "", [`src/folder/index${ending}`]: "" }, fields);
      check(root);
    });
  }
}
