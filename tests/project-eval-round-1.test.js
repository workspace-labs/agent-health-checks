"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { auditProject } = require("../skills/audit-project-health/scripts/audit-project");

function audit(t, filename, source, lines) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-eval-round-1-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "README.md"), "");
  fs.writeFileSync(path.join(root, filename), source);
  const report = auditProject({ projectPath: root });
  assert.equal(report.status, lines.length ? "Needs attention" : "Healthy");
  assert.deepEqual(report.findings.map(f => [f.code, f.line, f.message]), lines.length ? [
    ["dynamic-code-execution", lines[0], `${lines.length} dynamic code execution primitive${lines.length === 1 ? " was" : "s were"} found.`],
  ] : []);
}

for (const [name, filename, source] of [
  ["class and object methods", "main.js", `class Interpreter { eval(x) { return x; } }
const engine = { eval(x) { return x; } };`],
  ["function definitions", "main.js", `function eval(x) { return x; }
const generator = function* eval(value) { yield value; };`],
  ["async and static class methods", "main.js", `class Interpreter {
  async eval(x) { return x; }
  static eval(x)
  { return x; }
}`],
  ["a private method, getter and property uses", "main.js", `class Interpreter {
  #eval(x) { return x; }
  get eval() { return this.#eval(0); }
}`],
  ["class, interface and type signatures", "main.ts", `abstract class Interpreter { abstract eval(x: string): void; }
interface Script { eval(code: string): void; }
type Engine = { eval(x: string): Promise<unknown>; };`],
  ...["var", "let", "const"].map(kind => [
    `self declared with ${kind}`, "main.js", `${kind} self = this; self.eval(code); self['eval'](code);`,
  ]),
]) {
  test(`SRC-02 ${name} stay quiet`, t => audit(t, filename, source, []));
}

for (const [name, filename, source, lines] of [
  ["direct calls", "run.js", "eval(code);", [1]],
  ["calls in blocks", "run.js", "{ eval(code) }", [1]],
  ["calls as arguments", "run.js", "run(a, eval(code));", [1]],
  ["calls in ternaries", "run.ts", "const value = flag ? eval(code) : other;", [1]],
  ["multiline ternaries inside a class", "run.ts", "class C { value = flag ?\n  eval(code) : other; }", [2]],
  ["a real call before a new block", "run.js", "eval(code)\n{ followUp(); }", [1]],
  ["the global worker receiver", "worker.js", "// const self = this;\nself.eval(code);", [2]],
  ["ambient worker declarations", "worker.ts", "declare const self: DedicatedWorkerGlobalScope;\nself.eval(code);", [2]],
  ["actual eval beside a signature and inside a class method", "run.ts", `interface I { eval(x: string): void; }
class C { exec() { return eval(code); } }`, [2]],
]) {
  test(`SRC-02 ${name} remain findings`, t => audit(t, filename, source, lines));
}

for (const ext of ["jsx", "tsx"]) {
  const filename = `help.${ext}`;
  test(`SRC-12 plain and nested JSX text stays quiet in ${ext}`, t => audit(t, filename, `const tip = <>
  <p>Never call eval() here.</p>
  <p>Don't use <code>eval(code)</code> or new Function(code) here.</p>
</>;`, []));
  test(`SRC-12 JSX prop and child expressions still execute in ${ext}`, t => audit(t, filename, `const tip = <>
  <p>Never call eval() here.</p>
  <p title={eval(x)}>{eval(y)}</p>
</>;
eval(z);`, [3, 3, 5]));
}

for (const ext of ["js", "ts"]) {
  test(`SRC-12 comparisons and generics leave executable code visible in ${ext}`, t => audit(t, `code.${ext}`,
    "const answer = a < b;\nconst result = f<T>(eval(code));", [2]));
}

test("SRC-12 code following a self-closing JSX value is still examined", t => audit(t, "view.jsx",
  "const result = <View /> / eval(code);", [1]));
