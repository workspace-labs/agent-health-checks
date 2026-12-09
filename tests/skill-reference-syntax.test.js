"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { auditSkillRoots } = require("../skills/audit-agent-skills/scripts/audit-skills");

function fixture(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reference-syntax-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return auditSkillRoots({ roots: [root] }).skills;
}

const head = "---\nname: sample\ndescription: Use when cataloguing printed maps for an archive.\n";
function guide(t, body, targets = [], metadata = "", extras = {}) {
  return fixture(t, {
    "sample/SKILL.md": head + metadata + "---\n" + body,
    ...Object.fromEntries(targets.map(name => ["sample/" + name, ""])),
    ...extras,
  })[0];
}

function broken(skill) {
  return skill.findings.filter(f => f.code === "broken-reference").map(f =>
    [f.file, f.line, f.message.replace("Referenced file does not exist: ", "")]);
}

test("Markdown destinations decode character references and punctuation escapes once", t => {
  const forms = [
    ["A&amp;B.md", "A&B.md"], ["edition\\-one.md", "edition-one.md"],
    ["Le&copy;on.md", "Le©on.md"], ["unit&#45;2.md", "unit-2.md"],
    ["item&#x21;.md", "item!.md"], ["A\\&amp;B.md", "A&amp;B.md"],
    ["edition\\(new\\).md", "edition(new).md"], ["quote\\'.md", "quote'.md"],
    ["brace\\{map\\}.md", "brace{map}.md"],
  ];
  for (const [source, target] of forms) {
    for (const body of ["[map](" + source + ")", "[map]: " + source]) {
      assert.equal(guide(t, body, [target]).status, "Universal", body);
      assert.deepEqual(broken(guide(t, body)), [["SKILL.md", 5, target]], body);
    }
  }
});

test("nested labels and balanced destinations recognize up to 32 levels", t => {
  const label = "[".repeat(32) + "Map" + "]".repeat(32);
  const target = "guide" + "(".repeat(32) + "x" + ")".repeat(32) + ".md";
  for (const body of ["[Guide [edition one]](gone.md)", "[Guide](edition((one)).md)", label + "(" + target + ")"]) {
    const name = body.includes("gone.md") ? "gone.md" : body.includes("edition((") ? "edition((one)).md" : target;
    assert.equal(guide(t, body, [name]).status, "Universal");
    assert.deepEqual(broken(guide(t, body)), [["SKILL.md", 5, name]]);
  }
});

test("unmatched brackets and code inside a label preserve the following link", t => {
  for (const body of ["[".repeat(4000) + " [map](gone.md)", "[map `]`](gone.md)", "[map `[`](gone.md)"]) {
    assert.equal(guide(t, body, ["gone.md"]).status, "Universal");
    assert.deepEqual(broken(guide(t, body)), [["SKILL.md", 5, "gone.md"]]);
  }
});

test("wrapped reference definitions report the physical destination row", t => {
  const body = "Read [guide][first].\n\n[first]:\n  missing.md";
  assert.equal(guide(t, body, ["missing.md"]).status, "Universal");
  assert.equal(guide(t, "[first]:\nA normal paragraph follows.").status, "Universal");
  assert.deepEqual(broken(guide(t, body)), [["SKILL.md", 8, "missing.md"]]);
});

test("a list paragraph uses the item's content column for Markdown links", t => {
  for (const pad of ["   ", "    "]) {
    const body = "1. First item\n\n" + pad + "[Guide](gone.md)";
    assert.equal(guide(t, body, ["gone.md"]).status, "Universal");
    assert.deepEqual(broken(guide(t, body)), [["SKILL.md", 7, "gone.md"]]);
  }
  assert.equal(guide(t, "A code sample.\n\n    [Guide](gone.md)").status, "Universal");
  assert.equal(guide(t, "1. A code sample.\n\n       [Guide](gone.md)").status, "Universal");
  assert.deepEqual(broken(guide(t, "    [Guide](references/gone.md)")), [["SKILL.md", 5, "references/gone.md"]]);
});

test("only visible destinations contribute reference findings beside comments", t => {
  const body = "<!-- [old](gone.md) --> [current](live.md)\n<!--\n[retired](old.md)\n-->\n";
  const metadata = "# notes: references/front.md\n";
  const extras = { "sample/agents/openai.yaml": "interface:\n  icon_small: assets/current.svg # assets/old.svg\n" };
  const findings = broken(guide(t, body, [], metadata, extras));
  assert.deepEqual(findings, [["SKILL.md", 6, "live.md"], ["agents/openai.yaml", 2, "assets/current.svg"]]);
  assert.deepEqual(broken(guide(t, body, ["live.md", "assets/current.svg"], metadata, extras)), []);
  const quoted = { "sample/agents/openai.yaml": 'interface:\n  short_description: "Before # see assets/live.md"\n' };
  assert.deepEqual(broken(guide(t, "Prepare.", [], "", quoted)), [["agents/openai.yaml", 2, "assets/live.md"]]);
  assert.deepEqual(broken(guide(t, "Prepare.", [], "license: |\n    # see assets/live.md\n")),
    [["SKILL.md", 5, "assets/live.md"]]);
});

test("comment delimiters in HTML attributes and link titles leave adjacent links active", t => {
  const body = '<img title="<!--" src="assets/live.svg">\n[caption](guide.md "<!--")\n[visible](live.md)';
  assert.deepEqual(broken(guide(t, body)), [
    ["SKILL.md", 5, "assets/live.svg"], ["SKILL.md", 6, "guide.md"], ["SKILL.md", 7, "live.md"],
  ]);
  const list = "1. Step\n\n    <!--\n    [Old](references/gone.md)\n    -->\n\n    [Guide](new.md)";
  assert.deepEqual(broken(guide(t, list)), [["SKILL.md", 11, "new.md"]]);
  const extras = { "sample/agents/openai.yaml": 'interface:\n  short_description: Versions, "quoted # assets/retired.svg\n' };
  assert.deepEqual(broken(guide(t, "Prepare.", [], "", extras)), []);
});

test("desktop metadata alone is empty while an ordinary draft is a candidate", t => {
  const files = { "ordinary/draft.txt": "notes" };
  for (const [i, name] of [".DS_Store", "Thumbs.db", "desktop.ini"].entries()) files["empty-" + i + "/" + name] = "";
  const skills = fixture(t, files);
  assert.deepEqual(skills.map(s => [s.folder, s.findings.map(f => f.code)]), [["ordinary", ["missing-skill-md"]]]);
});
