"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { auditSkillRoots } = require("../skills/audit-agent-skills/scripts/audit-skills");

function scan(t, body, files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reference-verdicts-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const guide = "---\nname: sample\ndescription: Use when assembling a reference collection for an archive.\n---\n";
  for (const [name, content] of Object.entries({ "SKILL.md": guide + body, ...files })) {
    const file = path.join(root, "sample", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return auditSkillRoots({ roots: [root] }).skills[0];
}

function assertSingle(skill, status, code, value) {
  assert.equal(skill.status, status);
  const severity = code === "broken-reference" ? "error" : "review";
  const prefix = code === "broken-reference" ? "Referenced file does not exist: " : "Could not verify reference: ";
  assert.deepEqual(skill.findings.map(f => [f.code, f.severity, f.message]), [[code, severity, prefix + value]]);
}

test("a caller's build command stays quiet in SKILL.md", t => {
  const skill = scan(t, "Prefer `./gradlew`.");
  assert.equal(skill.status, "Universal");
  assert.deepEqual(skill.findings, []);
});

test("escaped Markdown and a multiline code span cannot create a broken link", t => {
  const skill = scan(t, [
    "Example text: \\[escaped](escaped.md).",
    "Code spelling: `a multiline",
    "[example](in-code.md)",
    "sample`. Real link [guide `id`](missing.md).",
    "",
    "An unmatched `tick with [another guide](second.md).",
    "",
    "[known](",
    '  known.md "Long title") then [third guide](third.md).',
  ].join("\n"), { "known.md": "" });
  assert.deepEqual(skill.findings.filter(f => f.code === "broken-reference").map(f => f.message),
    ["Referenced file does not exist: missing.md", "Referenced file does not exist: second.md",
      "Referenced file does not exist: third.md"]);
});

for (const file of ["README.md", "references/guide.md", "RESEARCH.md"]) {
  test("a missing local picture in " + file + " receives review", t => {
    const skill = scan(t, "Prepare a record.", { [file]: "![example](missing.png)" });
    assertSingle(skill, "Needs review", "unverified-reference", "missing.png");
  });
}

for (const target of ["./scripts/missing.sh", "references/missing.md", "${CLAUDE_SKILL_DIR}/assets/missing.svg"]) {
  test("SKILL.md identifies a missing conventional bundle path " + target, t => {
    const body = target.startsWith("references/") ? "- `" + target + "`" : "Run `" + target + "`.";
    assertSingle(scan(t, body), "Broken", "broken-reference", target);
  });
}

test("agents/openai.yaml distinguishes conventional asset paths from other icon paths", t => {
  const skill = scan(t, "Prepare a record.", {
    "agents/openai.yaml": 'interface:\n  icon_small: "./assets/small.svg"\n  icon_large: "./icons/large.svg"\n',
    "icons/present.svg": "",
  });
  assert.deepEqual(skill.findings.map(f => [f.file, f.code, f.severity, f.message]), [
    ["agents/openai.yaml", "broken-reference", "error", "Referenced file does not exist: ./assets/small.svg"],
    ["agents/openai.yaml", "unverified-reference", "review", "Could not verify reference: ./icons/large.svg"],
  ]);
});

test("an external relative link receives review even if an earlier component is missing", t => {
  for (const target of ["../external.txt", "absent/../../external.txt"]) {
    assertSingle(scan(t, "[example](" + target + ")"), "Needs review", "unverified-reference", target);
  }
});

test("only the Markdown link is a hard claim for an unconventional folder in SKILL.md", t => {
  const skill = scan(t, [
    "See [manual](manual/missing.md).",
    "See manual/other.md.",
    '<img src="manual/picture.png">',
    "    [example](code-sample.md)",
  ].join("\n"), { "manual/present.md": "" });
  assert.equal(skill.findings.filter(f => f.code === "broken-reference").length, 1);
  assert.equal(skill.findings[0].message, "Referenced file does not exist: manual/missing.md");
  assert.ok(skill.findings.some(f => f.message === "Could not verify reference: manual/other.md"));
  assert.ok(skill.findings.some(f => f.message === "Could not verify reference: manual/picture.png"));
});

const brokenReference = [["broken-reference", "error"]];
const reviewReference = [["unverified-reference", "review"]];
const noReference = [];
const archiveDescription = "Use when making 3D assets/audio for an archive collection.";

function withDescription(description) {
  return { "SKILL.md": "---\nname: sample\ndescription: " + description + "\n---\nPrepare a record.\n" };
}

function withYaml(value) {
  return { "agents/openai.yaml": "interface:\n" + value + "\n" };
}

const slashWordCases = [
  ["01 one-line description", "", noReference, withDescription(archiveDescription), "Universal"],
  ["02 description indented two spaces", "", noReference, withDescription("|\n  " + archiveDescription)],
  ["03 description indented four spaces", "", noReference, withDescription("|\n    " + archiveDescription)],
  ["04 assets in prose", "Make 3D assets/audio here.", noReference],
  ["05 scripts in prose", "Help people write scripts/tests quickly.", noReference],
  ["06 references in prose", "Compare the references/citations in a paper.", noReference],
  ["07 several slash words", "Make 3D assets/audio/video here.", noReference],
  ["08 assets folder exists", "Make 3D assets/audio here.", noReference, { "assets/a.svg": "<svg/>" }],
  ["09 instruction with an article", "Check the references/citations.", reviewReference],
  ["10 instruction verb", "Run scripts/deploy first.", reviewReference, {}, "Needs review"],
  ["11 capital letters", "The build uses scripts/Makefile.", brokenReference],
  ["12 hyphen", "The build uses scripts/deploy-site.", brokenReference],
  ["13 underscore", "The build uses scripts/run_all.", brokenReference],
  ["14 leading dot", "Keys sit in assets/.env here.", brokenReference],
  ["15 extension", "The build uses scripts/gone.sh.", brokenReference],
  ["16 inline code", "The tool is `scripts/deploy`.", brokenReference],
  ["17 relative prefix", "The tool is ./scripts/deploy here.", brokenReference],
  ["18 skill variable prefix", "The tool is ${CLAUDE_SKILL_DIR}/scripts/deploy here.", brokenReference],
  ["19a link target", "The tool is [the script](scripts/deploy).", brokenReference],
  ["19b shell fence", "```bash\nscripts/deploy\n```", brokenReference],
  ["20 YAML description", "Prepare a record.", noReference,
    withYaml('  short_description: "Make 3D assets/audio for archives"')],
  ["21 whole quoted YAML value", "Prepare a record.", brokenReference, withYaml('  icon_small: "assets/icon"')],
  ["22 present target", "Run scripts/deploy first.", noReference, { "scripts/deploy": "" }],
  ["extra Arabic", "Make 3D assets/صوت for an archive.", noReference],
  ["extra same line with prose first", "Make scripts/deploy or run `scripts/deploy`.", brokenReference],
  ["extra same line with inline code first", "Make `scripts/deploy` or run scripts/deploy.", brokenReference],
  ["extra whole unquoted YAML value", "Prepare a record.", brokenReference, withYaml("  icon_small: assets/icon")],
];

for (const [label, body, expected, files, status] of slashWordCases) {
  test("slash words " + label, t => {
    const skill = scan(t, body, files);
    const findings = skill.findings.filter(f => f.code === "broken-reference" || f.code === "unverified-reference");
    assert.deepEqual(findings.map(f => [f.code, f.severity]), expected);
    if (status) assert.equal(skill.status, status);
  });
}

const slashWordBoundaries = [
  ["digit", "The build uses scripts/step2 here.", brokenReference],
  ["encoded spelling", "The tool is assets/%61udio here.", brokenReference],
  ["line locator", "The tool is scripts/deploy:12 here.", brokenReference],
  ["combining mark", "Keep assets/cafe\u0301 in the collection.", noReference],
  ["begins a prose line", "Assets for the archive.\nassets/audio surface in examples.", noReference],
  ["quoted frontmatter instruction", "", reviewReference, withDescription('"Run scripts/deploy first when preparing the archive."')],
  ["indented code", "Prepare a record.\n\n    scripts/deploy", brokenReference],
  ["fence inside a block quote", "> ```bash\n> scripts/deploy\n> ```", brokenReference],
  ["fence inside a list", "- ```bash\n  scripts/deploy\n  ```", brokenReference],
  ["prose after leaving a fenced block quote", "> ```bash\n> echo ready\n\nMake assets/audio here.", noReference],
  ["HTML tag", 'Store <span data-file="assets/icon">the icon</span>.', brokenReference],
  ["reference-style link", "See [the assets/icon][picture].\n\n[picture]: overview.md", brokenReference,
    { "overview.md": "" }],
  ["reference link with a wrapped destination", "See [the assets/icon][picture].\n\n[picture]:\n  overview.md", brokenReference,
    { "overview.md": "" }],
  ["HTML example in a fence does not mark later prose", "```bash\n<!--\n```\nMake assets/audio here.", noReference],
  ["YAML quoted instruction", "Prepare a record.", reviewReference,
    withYaml('  short_description: "Run scripts/deploy first."')],
  ["YAML plain prose", "Prepare a record.", noReference, withYaml("  short_description: Make assets/audio here.")],
  ["YAML comment after a whole value", "Prepare a record.", brokenReference, withYaml("  icon_small: assets/icon # local icon")],
  ["YAML path in a comment", "Prepare a record.", brokenReference, withYaml('  short_description: "Archive output" # See assets/audio')],
  ["YAML prose in a block value", "Prepare a record.", noReference, withYaml("  short_description: |\n    assets/audio are archived.")],
  ["YAML whole block value", "Prepare a record.", brokenReference, withYaml("  icon_small: |\n    assets/icon")],
  ["YAML wrapped quoted instruction", "Prepare a record.", reviewReference,
    withYaml('  short_description: "Run\n    scripts/deploy first."')],
  ["YAML folded instruction", "Prepare a record.", reviewReference,
    withYaml("  short_description: >\n    Run\n    scripts/deploy first.")],
  ["YAML flow sequence with one whole value and one longer value", "Prepare a record.", brokenReference,
    withYaml('  examples: ["assets/icon", "Make assets/audio for the archive."]')],
  ["YAML comment outside a sequence's block value", "Prepare a record.", brokenReference,
    withYaml("  examples:\n    - detail: |\n        Some example text\n      # Path assets/audio")],
  ["YAML same pair in prose and as a whole value on separate lines", "Prepare a record.", brokenReference,
    withYaml("  short_description: Make assets/icon here.\n  icon_small: assets/icon")],
  ["instruction after quiet prose on the same line", "Make scripts/deploy, and run scripts/deploy.", reviewReference],
  ["quiet prose after an instruction on the same line", "Run scripts/deploy or mention scripts/deploy.", reviewReference],
];

for (const [label, body, expected, files] of slashWordBoundaries) {
  test("slash words boundary " + label, t => {
    const skill = scan(t, body, files);
    const findings = skill.findings.filter(f => f.code === "broken-reference" || f.code === "unverified-reference");
    assert.deepEqual(findings.map(f => [f.code, f.severity]), expected);
  });
}

const wrappedWordCases = [
  ["F2 body instruction", "Before you publish, run\nscripts/deploy to check.", reviewReference],
  ["F2 body instruction with article", "Then read the\nreferences/guide before you answer.", reviewReference],
  ["F2 block description", "", reviewReference, withDescription("|\n    First, run\n    scripts/deploy before.")],
  ["F2 wrapped quoted description", "", reviewReference, withDescription('"First, run\n  scripts/deploy before."')],
  ["F2 non-instruction before wrap", "Before you publish, make\nassets/audio for the page.", noReference],
  ["F2 blank line boundary", "Before you publish, run\n\nassets/audio for the page.", noReference],
  ["F2 heading boundary", "## Run\nassets/audio for the page.", noReference],
  ["F2 setext heading boundary", "Run\n===\nassets/audio for the page.", noReference],
  ["F2 fence boundary", "Before you publish, run\n```bash\nRun\n```\nassets/audio for the page.", noReference],
  ["F2 new list item boundary", "- Before you publish, run\n- assets/audio for the page.", noReference],
  ["F2 new nested item boundary", "- Before you publish, run\n    - assets/audio for the page.", noReference],
  ["F2 new frontmatter field boundary", "", noReference,
    withDescription("|\n  Before you publish, run\nlicense: |\n  assets/audio for the page.")],
  ["F2 blank line in block description", "", noReference,
    withDescription("|\n  Before you publish, run\n\n  assets/audio for the page.")],
  ["F3 nested bullet at two spaces", "- Media\n  - Make 3D assets/audio here.", noReference],
  ["F3 nested bullet at four spaces", "- Media\n    - Make 3D assets/audio here.", noReference],
  ["F3 nested tabbed bullet", "- Media\n\t- Make 3D assets/audio here.", noReference],
  ["F3 nested list paragraph", "1. Media\n\n    Make 3D assets/audio here.", noReference],
  ["F3 nested instruction", "- Media\n    - Run scripts/deploy first.", reviewReference],
  ["F3 indented code outside a list", "Prepare a record.\n\n    scripts/deploy", brokenReference],
  ["F3 indented code inside a list", "- Media\n\n      scripts/deploy", brokenReference],
  ["F3 nested inline code", "- Media\n    - The script is `scripts/deploy`.", brokenReference],
  ["F3 nested link", "- Media\n    - The [script](scripts/deploy) is used here.", brokenReference],
  ["F3 nested fence", "- Media\n    - Notes\n\n        ```bash\n        scripts/deploy\n        ```", brokenReference],
  ["F2 and F3 nested wrapped instruction", "- Media\n    - Before you publish, run\n      scripts/deploy to check.", reviewReference],
];

for (const [label, body, expected, files] of wrappedWordCases) {
  test("slash words " + label, t => {
    const skill = scan(t, body, files);
    const findings = skill.findings.filter(f => f.code === "broken-reference" || f.code === "unverified-reference");
    assert.deepEqual(findings.map(f => [f.code, f.severity]), expected);
  });
}

test("F1 empty YAML tool list allows the CLI to report both skills", t => {
  const { spawnSync } = require("node:child_process");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "reference-empty-list-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, "collection");
  const home = path.join(scratch, "home");
  fs.mkdirSync(home);
  for (const [name, description] of [
    ["with-list", "Use when assembling a reference collection for an archive."],
    ["healthy", "Use when scheduling a weekly walk around a neighborhood park."],
  ]) {
    const folder = path.join(root, name);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\nPrepare a record.\n`);
  }
  const agents = path.join(root, "with-list", "agents");
  fs.mkdirSync(agents);
  fs.writeFileSync(path.join(agents, "openai.yaml"), 'interface:\n  display_name: "Empty list"\ndependencies:\n  tools: []\n');
  const checker = require.resolve("../skills/audit-agent-skills/scripts/audit-skills");
  const run = spawnSync(process.execPath, [checker, "--root", "t=" + root, "--json"], {
    encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.summary.skills, 2);
  assert.deepEqual(report.skills.map(skill => [skill.name, skill.findings.map(f => [f.code, f.severity])])
    .sort(([left], [right]) => left.localeCompare(right)), [
    ["healthy", []],
    ["with-list", [["declared-dependency", "review"]]],
  ]);
});

const emptyListCases = [
  ["top-level list", "tools: []", [["openai-yaml-interface", "review"]]],
  ["list containing an empty list", "a:\n  - []", [["openai-yaml-interface", "review"]]],
  ["empty list beside a longer text value", 'interface:\n  short_description: "Make assets/audio for the archive."\ndependencies:\n  tools: []',
    [["declared-dependency", "review"]]],
  ["empty list beside a whole path value", 'interface:\n  icon_small: "assets/icon"\ndependencies:\n  tools: []',
    [...brokenReference, ["declared-dependency", "review"]]],
  ["nonempty list beside a whole path value", 'interface:\n  icon_small: "assets/icon"\ndependencies:\n  tools: [helper]',
    [...brokenReference, ["declared-dependency", "review"], ["unsupported-dependency-type", "review"]]],
];

for (const [label, yaml, expected] of emptyListCases) {
  test("F1 YAML " + label, t => {
    const skill = scan(t, "Prepare a record.", { "agents/openai.yaml": yaml + "\n" });
    assert.deepEqual(skill.findings.map(f => [f.code, f.severity]), expected);
  });
}

const containerWordCases = [
  ["F2 lazy continuation of a block quote", "> Before you publish, run\nscripts/deploy to check.", reviewReference],
  ["F2 lazy continuation of a nested block quote", "> > Before you publish, run\n> scripts/deploy to check.", reviewReference],
  ["F2 blank line ends a quoted paragraph", "> Before you publish, run\n\nassets/audio for archives.", noReference],
  ["F2 wrapped quote in a list", "- > Before you publish, run\n  > scripts/deploy to check.", reviewReference],
  ["F3 quoted tabbed list item", "> 1. Media\n> \n> \t\t- Make 3D assets/audio here.", noReference],
  ["F3 quoted indented code inside a list", "> - Media\n> \n>   \tMake 3D assets/audio here.", brokenReference],
  ["F3 code after a tab touching the quote marker", ">\t  scripts/deploy", brokenReference],
  ["F3 prose after a tab touching the quote marker", ">\t scripts/deploy to check.", noReference],
  ["F3 empty item followed by root indented code", "-\n\n    Make 3D assets/audio here.", brokenReference],
  ["F3 two lists opened on one line", "- - Media\n\n      Make 3D assets/audio here.", noReference],
  ["F3 another bullet below two lists opened on one line", "- - Media\n\n      - Make 3D assets/audio here.", noReference],
  ["F3 ordered start cannot interrupt a paragraph", "Opening paragraph.\n2. Media\n\n    scripts/deploy", brokenReference],
  ["F3 indented code after a setext heading", "Before you publish.\n-\n\n    scripts/deploy", brokenReference],
  ["F3 indented code after an HTML comment", "<!-- comment -->\n    scripts/deploy", brokenReference],
  ["F3 list indented code after an HTML comment", "- Media\n\n  <!-- comment -->\n      scripts/deploy", brokenReference],
];

for (const [label, body, expected] of containerWordCases) {
  test("slash words " + label, t => {
    const skill = scan(t, body);
    const findings = skill.findings.filter(f => f.code === "broken-reference" || f.code === "unverified-reference");
    assert.deepEqual(findings.map(f => [f.code, f.severity]), expected);
  });
}

test("F4 long list prefixes do not repeatedly check long thematic-break suffixes", t => {
  const body = "- ".repeat(1500) + "Run scripts/deploy first.";
  const nativeTest = RegExp.prototype.test;
  let checkedLength = 0;
  // Count the input to thematic-break checks instead of relying on machine speed.
  const probe = t.mock.method(RegExp.prototype, "test", function (input) {
    if (!this.global && !this.sticky && typeof input === "string" &&
        input.length > 128 && input.startsWith("- ") &&
        nativeTest.call(this, "- - -") && !nativeTest.call(this, "- - - x")) {
      checkedLength += input.length;
    }
    return nativeTest.call(this, input);
  });
  let skill;
  try {
    skill = scan(t, body);
  } finally {
    probe.mock.restore();
  }
  assertSingle(skill, "Needs review", "unverified-reference", "scripts/deploy");
  assert.ok(checkedLength <= 4 * body.length,
    `Thematic-break checks received ${checkedLength} characters for a ${body.length}-character line`);
});
