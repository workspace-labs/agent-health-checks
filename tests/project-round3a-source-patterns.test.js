"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const checker = process.env.ROUND3A_PROJECT_CHECKER || path.resolve(__dirname, "../skills/audit-project-health/scripts/audit-project.js");
const logs = "console.log(value);\n".repeat(4);

function scan(t, label, files, pkg) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "checker-source-patterns-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const contents = { "README.md": "", ...files };
  if (pkg) contents["package.json"] = JSON.stringify({ scripts: { test: "node --test" }, ...pkg });
  for (const [name, source] of Object.entries(contents)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
  }
  const child = spawnSync(process.execPath, [checker, "--json", "--path", root], { encoding: "utf8", timeout: 4000 });
  assert.ifError(child.error);
  const report = JSON.parse(child.stdout);
  if (process.env.ROUND3A_PROJECT_CHECKER) {
    const findings = report.findings.map(({ code, file, line, message }) => [code, file, line, message]);
    const notices = report.notices.map(({ code }) => code);
    t.diagnostic(JSON.stringify({ label, status: report.status, exit: child.status, findings, notices }));
  }
  return { report, exit: child.status, codes: report.findings.map(({ code }) => code).sort() };
}

for (const ext of ["jsx", "tsx"]) {
  test("SRC-04 apostrophe JSX text preserves following code in " + ext, t => {
    const files = { ["src/Card." + ext]: "const Card = () => <p>Don't call eval(value) here</p>;\n\neval(value);\n" };
    const { report, exit } = scan(t, ext + " apostrophe", files);
    assert.equal(exit, 2);
    assert.deepEqual(report.findings.map(({ code, line }) => [code, line]), [["dynamic-code-execution", 3]]);
  });
}

test("SRC-04 comparisons, typed generics and escaped line continuations preserve source evidence", t => {
  const files = {
    "src/card.tsx": "const f = <T,>(value: T) => value;\nconst n = a < b;\nconst label = 'escaped \\\n eval(value)';\neval(value);\n",
  };
  const { report } = scan(t, "JSX ambiguity controls", files);
  assert.deepEqual(report.findings.map(({ code, line }) => [code, line]), [["dynamic-code-execution", 5]]);
});

for (const statement of ["debugger;", "debugger // on a new line", "debugger /* pause */;", "if (ready) { debugger }", "{debugger}", "debugger"]) {
  test("SRC-09 one executable statement is found: " + statement, t => {
    const { report, exit } = scan(t, statement, { "src/app.js": statement });
    assert.equal(exit, 0);
    assert.equal(report.status, "Watch");
    assert.deepEqual(report.findings.map(({ code, message }) => [code, message]), [
      ["debug-residue", "1 debugger or console.log statements remain in source files."],
    ]);
  });
}

test("SRC-09 debugger properties and keys are quiet", t => {
  const source = "chrome.debugger.attach();\nconst api = chrome.debugger;\nvoid thing.debugger;\nconst opts = { debugger: true };\nclass Example { debugger; }\n";
  const { report, codes, exit } = scan(t, "debugger look-alikes", { "src/app.js": source });
  assert.equal(exit, 0);
  assert.equal(report.status, "Healthy");
  assert.deepEqual(codes, []);
});

test("DOC-05 counts below thresholds are disclosed without a finding", t => {
  const source = "console.log(1);\nconsole.log(2);\n// TODO TODO FIXME\n";
  const { report, exit } = scan(t, "below thresholds", { "src/app.js": source });
  assert.equal(exit, 0);
  assert.equal(report.status, "Healthy");
  assert.deepEqual(report.notices.filter(({ code }) => code === "below-threshold"), [
    { code: "below-threshold", actionable: false, message: "Seen below the finding thresholds: 2 console.log, 3 TODO." },
  ]);
});

test("DOC-05 thresholds remain four console.log calls and eight TODO/FIXME comments", t => {
  const source = logs + "// TODO FIXME TODO FIXME TODO FIXME TODO FIXME\n";
  const { report, codes } = scan(t, "at thresholds", { "src/app.js": source });
  assert.equal(report.status, "Watch");
  assert.deepEqual(codes, ["debug-residue", "todo-concentration"]);
  assert.ok(!report.notices.some(({ code }) => code === "below-threshold"));
});

test("SRC-10 Function calls through each global form count once", t => {
  const forms = ["Function", "window.Function", "globalThis.Function", "self.Function", "global.Function"];
  const source = forms.map(name => name + "(code); new " + name + "(code);").join("\n");
  const { report, exit } = scan(t, "direct and qualified constructors", { "src/app.js": source });
  assert.equal(exit, 2);
  assert.deepEqual(report.findings.map(({ code, message }) => [code, message]), [
    ["dynamic-code-execution", "10 dynamic code execution primitives were found."],
  ]);
});

test("SRC-10 non-global Function methods, declarations and longer names stay quiet", t => {
  const source = [
    "Type.Function(code); new ast.Function(code); new FunctionBuilder(code); x instanceof Function;",
    "function Function() {} const built = { Function() {} }; class Type { Function() {} }",
    "other.global.Function(code); setTimeout('code', 0);",
  ].join("\n");
  const { report, codes } = scan(t, "constructor look-alikes", { "src/app.js": source });
  assert.equal(report.status, "Healthy");
  assert.deepEqual(codes, []);
});

test("SRC-08 strings, comments and look-alike names do not count as source", t => {
  const source = [
    "/* console.log(value); console.log(value); catch {} */",
    "const message = 'console.log(value); console.log(value); catch {} TODO TODO TODO TODO TODO TODO TODO TODO';",
    "myconsole.log(value); xcatch {}",
    "class Example { work() {} catch() {} }",
    "const patterns = /catch {}/;",
    "try { app(); } catch { /* Fall back to the default input. */ }",
  ].join("\n");
  const { report, codes } = scan(t, "inert code and notes", { "src/app.js": source });
  assert.equal(report.status, "Healthy");
  assert.deepEqual(codes, []);
  assert.ok(!report.notices.some(({ code }) => code === "below-threshold"));
});

test("SRC-08 template and JSX expressions count, comments supply TODOs, and a real empty catch counts", t => {
  const source = [
    "const Card = () => <p>{console.log(1)}{console.log(2)} Don't call console.log(value)</p>;",
    'const value = `printed ${console.log(3)} and ${console.log(4)}`;',
    "try { app(); } catch (error) {}",
    "// TODO TODO FIXME",
    "/* TODO FIXME TODO FIXME TODO */",
  ].join("\n");
  const { report } = scan(t, "real embedded expressions", { "src/app.jsx": source });
  const counts = Object.fromEntries(report.findings.map(({ code, message }) => [code, message]));
  assert.deepEqual(counts, {
    "debug-residue": "4 debugger or console.log statements remain in source files.",
    "empty-catch": "1 empty catch block suppresses errors without evidence.",
    "todo-concentration": "8 TODO/FIXME markers remain in source files.",
  });
});

test("SRC-08 regex literals after control blocks stay quiet and division still exposes real calls", t => {
  const regex = [
    "if (ready) {}",
    "/debugger;/.test(value);",
    "if (ready) /console.log(value)/.test(value);",
    "function setup() {}",
    "/console.log(value)/.test(value);",
    "try { work(); } catch (error) { handle(error); }",
    "/console.log(value)/.test(value);",
    "if (ready) {}",
    "/console.log(value)/.test(value);",
  ].join("\n");
  const inert = scan(t, "regex following a block", { "src/app.js": regex });
  assert.deepEqual(inert.codes, []);
  assert.ok(!inert.report.notices.some(note => note.code === "below-threshold"));

  const division = "const fn = function() {} / (console.log(1), console.log(2), console.log(3), console.log(4), 1);";
  assert.deepEqual(scan(t, "division after function expression", { "src/app.js": division }).codes, ["debug-residue"]);
});

test("SRC-07 logs in command-only transitive helpers are quiet, but a shared helper is checked", t => {
  const files = { "bin/report.js": "require('../lib/wrapper');", "lib/wrapper.js": "require('./output');", "lib/output.js": logs };
  const bin = { bin: "bin/report.js" };
  const shared = { ...files, "src/app.js": "require('../lib/output');" };
  const helper = scan(t, "bin with transitive helper", files, bin);
  const sharedModule = scan(t, "shared with application", shared, bin);
  const declaredAppEntry = scan(t, "declared app entry is a command helper", files, { ...bin, main: "lib/output.js" });
  assert.deepEqual(helper.codes, []);
  assert.deepEqual(sharedModule.codes, ["debug-residue"]);
  assert.deepEqual(declaredAppEntry.codes, ["debug-residue"]);
});

for (const [command, file] of [
  ["node scripts/out.js", "scripts/out.js"],
  ["node -r dotenv/config --trace-warnings scripts/out.js", "scripts/out.js"],
  ["node --import tsx scripts/out.ts", "scripts/out.ts"],
  ["tsx scripts/out.ts", "scripts/out.ts"],
  ["npx tsx scripts/out.ts", "scripts/out.ts"],
  ["cross-env MODE=release node scripts/out.js", "scripts/out.js"],
  ["pnpm exec tsx scripts/out.ts", "scripts/out.ts"],
  ["dotenv -e .env.example -- node scripts/out.js", "scripts/out.js"],
  ["ts-node --project tsconfig.scripts.json scripts/out.ts", "scripts/out.ts"],
  ["bun scripts/out.ts", "scripts/out.ts"],
  ["deno run --allow-read scripts/out.ts", "scripts/out.ts"],
]) {
  test("SRC-07 script command file: " + command, t => {
    const files = { [file]: logs };
    const pkg = { scripts: { test: "node --test", report: command } };
    assert.deepEqual(scan(t, command, files, pkg).codes, []);
  });
}

test("SRC-07 a file passed as data or option value still gets checked", t => {
  const files = { "src/app.js": logs, "src/tool.js": "" };
  const commands = { scripts: { test: "node --test", report: "cat src/app.js && node --require src/app.js src/tool.js" } };
  assert.deepEqual(scan(t, "script data and option value", files, commands).codes, ["debug-residue"]);
});

test("SRC-07 an extensionless app entry supersedes command-only reachability", t => {
  const files = { "bin/report.js": "require('../lib/output');", "lib/output.js": logs };
  const report = scan(t, "extensionless declared app entry", files, { bin: "bin/report.js", main: "lib/output" });
  assert.deepEqual(report.codes, ["debug-residue"]);
});

test("SRC-07 a helper shared with the package start entry is still checked", t => {
  const files = {
    "src/server.js": "require('../lib/output');",
    "bin/report.js": "require('../lib/output');",
    "lib/output.js": logs,
  };
  const pkg = { scripts: { test: "node --test", start: "node src/server.js", report: "node bin/report.js" } };
  assert.deepEqual(scan(t, "start and CLI shared helper", files, pkg).codes, ["debug-residue"]);
});

test("A1 and SRC-07 metadata references do not establish a runtime load", t => {
  const files = {
    "bin/report.js": "require('../lib/output');",
    "lib/output.js": logs,
    "tests/file.ts": "require('./absent');",
    "src/app.ts": "import type { Kind } from '../tests/file'; require.resolve('../lib/output');",
  };
  const pkg = { bin: "bin/report.js" };
  const reference = scan(t, "reference-only modules", files, pkg);
  assert.deepEqual(reference.codes, ["broken-relative-import"]);
  assert.equal(reference.report.findings[0].severity, "low");
  assert.match(reference.report.findings[0].message, /\(in test code\)$/);

  files["src/app.ts"] += " import { Kind } from '../tests/file'; require('../lib/output');";
  const runtime = scan(t, "same-path runtime modules", files, pkg);
  assert.deepEqual(runtime.codes, ["broken-relative-import", "debug-residue"]);
  assert.equal(runtime.report.findings[0].confidence, "confirmed");
});

for (const guard of [
  "process.argv[1] === fileURLToPath(import.meta.url)",
  "import.meta.url === pathToFileURL(process.argv[1]).href",
  "import.meta.main",
]) {
  test("REAL-11 ES-module main guard: " + guard, t => {
    const files = { "bin/report.mjs": "import { render } from '../lib/output.mjs';\nif (" + guard + ") render();", "lib/output.mjs": logs };
    assert.deepEqual(scan(t, guard, files).codes, []);
  });
}

test("REAL-11 guards in strings and comments and ordinary argument reads are quiet as guards", t => {
  const source = "// import.meta.main\nconst note = 'process.argv[1] === fileURLToPath(import.meta.url)';\nvoid process.argv[1];\n" + logs;
  assert.deepEqual(scan(t, "non-guard argument reads", { "src/app.mjs": source }).codes, ["debug-residue"]);
});

test("B8 same path short-circuit is optional and different paths stay confirmed", t => {
  const source = "const c = fs.existsSync('./x.js') && require('./x.js');\nconst d = fs.existsSync('./different.js') && require('./y.js');";
  const { report, codes, exit } = scan(t, "&& guard", { "main.cjs": source });
  assert.equal(exit, 2);
  assert.deepEqual(codes, ["broken-relative-import"]);
  assert.equal(report.findings[0].confidence, "confirmed");
  assert.match(report.findings[0].message, /\.\/y\.js/);
  assert.deepEqual(report.notices.filter(({ code }) => code === "import-optional-absent").map(({ message }) => message), [
    "Optional import ./x.js in main.cjs is absent (guarded load).",
  ]);
});

test("B8 negation, OR, and an unrelated trailing expression cannot hide a broken import", t => {
  const source = [
    "const a = !fs.existsSync('./a.js') && require('./a.js');",
    "const b = ready || fs.existsSync('./b.js') && require('./b.js');",
    "const c = fs.existsSync('./c.js') && run() ? require('./c.js') : undefined;",
  ].join("\n");
  const { codes } = scan(t, "&& guard controls", { "main.cjs": source });
  assert.deepEqual(codes, Array(3).fill("broken-relative-import"));
});

test("B8 webpack-shaped keys and properties do not exempt actual source", t => {
  const source = "const data = { __webpack_require__: 1 }; data.__webpack_require__(1);\neval(value);";
  const { codes } = scan(t, "webpack false marker", { "app.js": source });
  const control = scan(t, "webpack callable marker", { "app.js": "function __webpack_require__(id) {}\neval(value);" });
  assert.deepEqual(codes, ["dynamic-code-execution"]);
  assert.deepEqual(control.codes, []);
  assert.ok(control.report.notices.some(({ code }) => code === "bundled-files-not-judged"));
});
