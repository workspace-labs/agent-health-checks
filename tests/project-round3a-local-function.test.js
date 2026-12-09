"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const checker = path.resolve(__dirname, "../skills/audit-project-health/scripts/audit-project.js");

test("L1 Function bindings suppress only bare calls in the same file", t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "project-checker-function-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const quiet = [
    ["review parameter", "function g(Function) { return Function(1) }"],
    ["constructor through a parameter", "function g(Function) { return new Function(input) }"],
    ["typed parameters", "function g(other: Map<string, number>, Function?: Factory): Result { return Function(input); }"],
    ["generic constraint with a function type", "function g<T extends (input: unknown) => number>(Function: T) { return Function(input); }"],
    ["default and rest parameters", "function g(other = make(), ...Function) { return Function[0](input); }\nFunction(input);"],
    ["arrow parameter", "const g = Function => new Function(input);"],
    ["async arrow parameter", "const g = async (Function) => Function(input);"],
    ["default-exported arrow", "export default (Function) => Function(input);"],
    ["typed arrow parameter", "const g = (Function: Factory): Result => Function(input);"],
    ["method parameter", "class Tool { build(Function) { return new Function(input); } }"],
    ["quoted method parameter", "const tool = { 'build'(Function) { return Function(input); } };"],
    ["curried arrow parameter", "const g = () => (Function) => Function(input);"],
    ["per-file parameter", "function inject(Function) {}\nFunction(input);"],
    ["const binding", "const Function = factory;\nFunction(input);"],
    ["let binding", "let Function = factory;\nnew Function(input);"],
    ["var binding", "var Function = factory;\nFunction(input);"],
    ["function declaration", "function Function(input) { return input; }\nFunction(input);"],
    ["class declaration", "class Function {}\nnew Function(input);"],
    ["default import", "import Function from 'factory';\nFunction(input);"],
    ["named import", "import { Function } from 'factory';\nFunction(input);"],
    ["named import alias", "import { factory as Function } from 'factory';\nnew Function(input);"],
    ["namespace import", "import * as Function from 'factory';\nFunction(input);"],
    ["destructured parameter", "function build({ factory: Function }) { return Function(input); }"],
    ["destructured declaration", "const [unused, { factory: Function }] = options;\nFunction(input);"],
    ["later declarator", "const one = make(0, 1), Function = factory;\nFunction(input);"],
    ["later declarator after in expression", "const one = key in table, Function = factory;\nFunction(input);"],
  ].map(([name, source]) => ({ name, files: { "app.ts": source }, count: 0 }));

  const qualified = ["window", "globalThis", "self", "global"]
    .flatMap(receiver => [receiver + ".Function(input);", "new " + receiver + ".Function(input);"])
    .join("\n");
  const cases = [...quiet,
    { name: "qualified globals beside a bound name", files: { "app.ts": "const Function = factory;\nFunction(input);\n" + qualified }, count: 8 },
    { name: "unbound globals", files: { "app.ts": "Function(input);\nnew Function(input);" }, count: 2 },
    { name: "separate files", files: {
      "local.ts": "function g(Function) { return Function(input); }",
      "global.ts": "new Function(input);",
    }, count: 1 },
    { name: "function type annotation", files: {
      "app.ts": "const identity: (Function: number) => number = x => x;\nFunction(input);",
    }, count: 1 },
    { name: "interface signature", files: {
      "app.ts": "interface Factory { build(Function: number): { ok: boolean }; }\nFunction(input);",
    }, count: 1 },
    { name: "ambient function and overload signatures", files: {
      "app.ts": "declare function injected(Function: number): void;\nfunction overload(Function: number): number;\nfunction overload(x: number) { return x; }\nFunction(input);",
    }, count: 1 },
    { name: "type alias method signature", files: {
      "app.ts": "type Factory = { build(Function: number): { ok: boolean } };\nFunction(input);",
    }, count: 1 },
    { name: "generic call arguments", files: {
      "app.ts": "const instance = create<Builder, Function>();\nFunction(input);",
    }, count: 1 },
    { name: "function type in a generic annotation", files: {
      "app.ts": "const lookup: Map<(input: number) => number, Function> = source;\nFunction(input);",
    }, count: 1 },
    { name: "ternary call argument", files: {
      "app.ts": "const result = ready ? run(Function) : () => 0;\nFunction(input);",
    }, count: 1 },
    { name: "comparisons before a global call", files: {
      "app.ts": "let accumulator = 0;\n" + "accumulator += a > (b);\n".repeat(9000) + "Function(input);",
    }, count: 1 },
    { name: "look-alikes", files: { "app.ts": [
      "import { Function as factory } from 'factory';",
      "import type { Function } from 'types';",
      "const alias: Function = factory, fromGlobal = Function;",
      "const { Function: other } = object;",
      "const tools = { Function() {}, property: 'const Function = 1;' };",
      "// function example(Function) {}",
      "function helper(value = Function) { return value; }",
      "function typed(value: Map<string, Function>) { return value; }",
      "call(Function);",
      "tools.Function(input);",
      "Function(input);",
    ].join("\n") }, count: 1 },
  ];

  const observed = cases.map(({ name, files }, index) => {
    const root = path.join(base, String(index));
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, "README.md"), "Static fixture");
    for (const [file, source] of Object.entries(files)) fs.writeFileSync(path.join(root, file), source);
    const child = spawnSync(process.execPath, [checker, "--path", root, "--json"], { encoding: "utf8", timeout: 8000 });
    assert.ifError(child.error);
    assert.equal(child.stderr, "");
    const report = JSON.parse(child.stdout);
    return [name, child.status, report.status, report.findings.map(({ code, message }) => [code, message])];
  });

  const expected = cases.map(({ name, count }) => count
    ? [name, 2, "Needs attention", [["dynamic-code-execution",
      count + " dynamic code execution primitive" + (count === 1 ? " was" : "s were") + " found."]]]
    : [name, 0, "Healthy", []]);
  assert.deepEqual(observed, expected);
});
