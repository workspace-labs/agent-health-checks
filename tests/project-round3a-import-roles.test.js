"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { relativeImportLiterals } = require("../skills/audit-project-health/scripts/import-context");

function loadRoles(source, filename) {
  return [...relativeImportLiterals(source, filename)].map(({ spec, referenceOnly }) => [spec, Boolean(referenceOnly)]);
}

test("Round 3a resolves references without treating require.resolve as a module load", () => {
  const source = "require . resolve ('./only-a-path'); require('./actually-loads');";
  assert.deepEqual(loadRoles(source, "app.js"), [
    ["./only-a-path", true], ["./actually-loads", false],
  ]);
});

test("Round 3a explicit TypeScript type imports and re-exports are references", () => {
  const source = [
    "import /* type modifier follows */ type { from as From } from './named';",
    "import type Example from './default';",
    "import type * as Namespace from './namespace';",
    "import type Other = require('./import-equals');",
    "export type { Example as Result } from './re-export';",
    "export type * from './re-export-all';",
  ].join("\n");
  assert.deepEqual(loadRoles(source, "app.ts"), [
    ["./named", true], ["./default", true], ["./namespace", true],
    ["./import-equals", true], ["./re-export", true], ["./re-export-all", true],
  ]);
});

test("Round 3a value imports and later imports of the same file stay visible as loads", () => {
  const source = [
    "import type from './runtime-identifier';",
    "import type, { n } from './runtime-and-named';",
    "import type { Example } from './used-twice';",
    "import './used-twice';",
    "import { type OnlyAType } from './may-emit-a-load';",
    "export type PublicName = string;",
    "export { value } from './runtime-re-export';",
  ].join("\n");
  assert.deepEqual(loadRoles(source, "app.tsx"), [
    ["./runtime-identifier", false], ["./runtime-and-named", false],
    ["./used-twice", true], ["./used-twice", false], ["./may-emit-a-load", false],
    ["./runtime-re-export", false],
  ]);
});

test("Round 3a type-only metadata does not leak from comments or strings", () => {
  const source = [
    "/* export type { No } from './comment'; */",
    "const example = \"import type { No } from './sample';\";",
    "import { value } from './real';",
  ].join("\n");
  assert.deepEqual(loadRoles(source, "app.mts"), [["./real", false]]);
});
