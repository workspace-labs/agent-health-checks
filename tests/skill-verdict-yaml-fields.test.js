"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { auditSkillRoots } = require("../skills/audit-agent-skills/scripts/audit-skills");

const description = "Use when arranging color swatches by their spectral wavelengths.";
function scan(t, value = description, fields = [], name = "swatches") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yaml-verdict-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "swatches");
  fs.mkdirSync(dir);
  const lines = ["---", "name: " + name, "description: " + value, ...fields, "---", "Read the guide."];
  fs.writeFileSync(path.join(dir, "SKILL.md"), lines.join("\n"));
  return auditSkillRoots({ roots: [root] }).skills[0];
}

test("block text retains an indented hash and ends at an outdented comment", t => {
  for (const [style, separator] of [["|-", "\n"], [">-", " "]]) {
    const body = style + "\n  " + description + "\n  # text in the description";
    for (const suffix of ["", "\n # a YAML comment"]) {
      const skill = scan(t, body + suffix, ["license: MIT"]);
      assert.deepEqual(skill.findings, []);
      assert.equal(skill.frontmatter.description, description + separator + "# text in the description");
      assert.equal(skill.frontmatter.license, "MIT");
    }
  }
});

test("plain text cannot resume after a YAML comment", t => {
  for (const comment of ["\n  # separate comment", " # trailing comment"]) {
    const skill = scan(t, description + comment + "\n  additional words");
    assert.equal(skill.status, "Broken");
    assert.deepEqual(skill.findings.map(f => f.code), ["invalid-yaml"]);
  }
  assert.deepEqual(scan(t, description + "\n  additional words").findings, []);
  assert.deepEqual(scan(t, description + "\n  # separate comment", ["license: MIT"]).findings, []);
});

test("leading blank lines cannot exceed the inferred block width", t => {
  for (const style of ["|-", ">-"]) {
    const skill = scan(t, style + "\n \n    \n  " + description);
    assert.equal(skill.status, "Broken");
    assert.deepEqual(skill.findings.map(f => f.code), ["invalid-yaml"]);
    const clean = scan(t, style + "\n \n  \n  " + description);
    assert.deepEqual(clean.findings, []);
    assert.equal(clean.frontmatter.description, "\n\n" + description);
  }
});

test("name syntax and folder comparisons use the decoded name including padding", t => {
  for (const name of ["' swatches '", '"swatches\\n"', "|\n  swatches"]) {
    const skill = scan(t, description, [], name);
    assert.equal(skill.status, "Broken");
    assert.deepEqual(skill.findings.map(f => f.code), ["invalid-name", "folder-name-mismatch"]);
  }
  assert.deepEqual(scan(t, description, [], "'swatches'").findings, []);
});

test("each optional metadata field is checked against its expected shape", t => {
  for (const [field, value, shape] of [
    ["license", "[MIT]", "list"], ["license", "{}", "map"],
    ["compatibility", "\n  - " + "a".repeat(600), "list"], ["compatibility", "{}", "map"],
    ["metadata", "MIT", "text"], ["metadata", "[]", "list"],
    ["license", "true", "boolean"], ["compatibility", "\n  123", "number"],
    ["compatibility", "1".repeat(600), "number"],
  ]) {
    const skill = scan(t, description, [field + ": " + value]);
    assert.equal(skill.status, "Broken", field);
    assert.deepEqual(skill.findings.map(f => [f.code, f.axis, f.severity, f.line]),
      [["invalid-field-type", "structure", "error", 4]]);
    assert.ok(skill.findings[0].message.includes(field) && skill.findings[0].message.includes(shape));
  }
  assert.deepEqual(scan(t, description, ['license: "true"', "compatibility: |-\n  123"]).findings, []);
  assert.deepEqual(scan(t, description, ["license: MIT", "compatibility: Node", "metadata:", "  author: Ada"]).findings, []);
});

test("description limit counts supplementary characters as single Unicode code points", t => {
  const atLimit = description + "🌱".repeat(1024 - Array.from(description).length);
  assert.deepEqual(scan(t, atLimit).findings, []);
  const overLimit = scan(t, atLimit + "🌱");
  assert.equal(overLimit.status, "Broken");
  assert.deepEqual(overLimit.findings.map(f => f.code), ["description-too-long"]);
});

test("F6 plain names retain trailing Unicode space and discard YAML separation", t => {
  for (const space of ["\u00a0", "\u2003", "\u3000", "\u205f", "\u1680", "\ufeff"]) {
    for (const suffix of ["", " \t# comment"]) {
      const skill = scan(t, description, [], "swatches" + space + suffix);
      assert.equal(skill.frontmatter.name, "swatches" + space);
      assert.deepEqual(skill.findings.map(f => f.code), ["invalid-name", "folder-name-mismatch"]);
    }
  }
  for (const name of ["swatches ", "swatches\t", "swatches \t# comment"]) {
    assert.deepEqual(scan(t, description, [], name).findings, []);
  }
});

test("F7 a shallower comment can follow an empty YAML block", t => {
  for (const [style, expected] of [["|", ""], [">-", ""], ["|+", "\n"]]) {
    const skill = scan(t, description, ["license: " + style, "    ", " # c", "metadata: {}"]);
    assert.deepEqual(skill.findings, []);
    assert.equal(skill.frontmatter.license, expected);
  }
  const content = scan(t, description, ["license: |", "    ", "    # c", "metadata: {}"]);
  assert.deepEqual(content.findings, []);
  assert.equal(content.frontmatter.license, "\n# c\n");
  const invalid = scan(t, description, ["license: |", "    ", "  text", "metadata: {}"]);
  assert.deepEqual(invalid.findings.map(f => f.code), ["invalid-yaml"]);
});

test("F8 an empty name produces a single missing-name finding", t => {
  for (const name of ["", "''", "'   '"]) {
    const skill = scan(t, description, [], name);
    assert.equal(skill.status, "Broken");
    assert.deepEqual(skill.findings.map(f => f.code), ["missing-name"]);
  }
  assert.deepEqual(scan(t, description, [], "swatches").findings, []);
});

test("F9 null optional fields are accepted as omitted", t => {
  for (const field of ["license: null", "compatibility:", "metadata:", "license: ~",
    "metadata: Null", "compatibility: NULL", "license: # comment"]) {
    const skill = scan(t, description, [field]);
    assert.equal(skill.status, "Universal", field);
    assert.deepEqual(skill.findings, [], field);
  }
  assert.deepEqual(scan(t).findings, []);
  for (const field of ["metadata: 'null'", "metadata: ''", "compatibility: false"]) {
    assert.deepEqual(scan(t, description, [field]).findings.map(f => f.code), ["invalid-field-type"], field);
  }
});
