"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

function readInstructions(dir, project) {
  const skillDir = fs.realpathSync(dir);
  const text = fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8");
  const link = text.match(/\[bundled scanner\]\(([^)]+)\)/);
  assert.ok(link, "instructions must identify the bundled scanner");
  const checker = fs.realpathSync(path.join(skillDir, link[1]));
  assert.ok(isInside(skillDir, checker), "scanner must belong to the trusted skill");
  if (project) {
    assert.ok(!isInside(fs.realpathSync(project), checker), "scanner must be outside the project");
  }
  const commands = [...text.matchAll(/^[ \t]*```bash\r?\n([\s\S]*?)^[ \t]*```/gm)]
    .flatMap(block => block[1].trim().split(/\r?\n/).map(line => line.trim()));
  return { checker, commands, text };
}

function run(command, cwd, env, expectedExit = 0) {
  assert.match(command, /^node "\$CHECKER"(?: --root "candidate=\$CANDIDATE")?(?: --root "collection=\$COLLECTION"| --path "\$PROJECT")?(?: --json)?$/);
  // Run the published command with the same shell variables on both platforms.
  const windows = process.platform === "win32";
  const shell = windows ? "powershell.exe" : "/bin/sh";
  const args = windows ? ["-NoProfile", "-NonInteractive", "-Command",
    '$CHECKER=$env:CHECKER; $PROJECT=$env:PROJECT; $COLLECTION=$env:COLLECTION; $CANDIDATE=$env:CANDIDATE; ' +
    command + '; exit $LASTEXITCODE'] : ["-c", command];
  const result = spawnSync(shell, args, { cwd, env, encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.status, expectedExit, `${command}\n${result.stderr}`);
  return result.stdout;
}

function writeSkill(root, name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: Use when the user asks to summarize the evidence in a text report.\n---\n\n# Read the report\n`);
}

test("published skill commands run the bundled checkers from either working directory", t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "documented commands "));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const home = path.join(temp, "home");
  const collection = path.join(temp, "sample collection");
  const shippedSkills = path.join(__dirname, "..", "skills");
  const defaultRoot = path.join(home, ".claude", "skills");
  const installedChecker = path.join(defaultRoot, "audit-agent-skills");
  writeSkill(defaultRoot, "default-sample");
  fs.cpSync(path.join(shippedSkills, "audit-agent-skills"), installedChecker, { recursive: true });
  writeSkill(collection, "explicit-sample");

  const unrelated = path.join(temp, "empty folder");
  const project = path.join(temp, "sample project");
  fs.mkdirSync(unrelated);
  fs.mkdirSync(path.join(project, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(project, "package.json"), '{"name":"sample","main":"missing.js"}');
  for (const file of ["audit-skills.js", "audit-project.js"]) {
    fs.writeFileSync(path.join(project, "scripts", file), 'console.log("fixture script");\n');
  }

  const skills = readInstructions(installedChecker);
  const projects = readInstructions(path.join(shippedSkills, "audit-project-health"));
  const env = { ...process.env, HOME: home, USERPROFILE: home,
    COLLECTION: fs.realpathSync(collection), CANDIDATE: path.join(defaultRoot, "default-sample"),
    PROJECT: fs.realpathSync(project),
    PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH };
  assert.equal(skills.commands.length, 4);
  assert.equal(projects.commands.length, 2);
  for (const cwd of [unrelated, project]) {
    const skillReports = skills.commands.map(cmd => run(cmd, cwd, { ...env, CHECKER: skills.checker }));
    assert.match(skillReports[0], /Skills Checker[^\n]*2 unique skills/);
    assert.match(skillReports[0], /default-sample/);
    const names = JSON.parse(skillReports[1]).skills.map(s => s.name).sort();
    assert.deepEqual(names, ["audit-agent-skills", "default-sample"]);
    assert.equal(JSON.parse(skillReports[2]).skills[0].name, "explicit-sample");
    const preview = JSON.parse(skillReports[3]);
    assert.deepEqual(preview.skills.map(s => s.name).sort(), ["default-sample", "explicit-sample"]);
    assert.deepEqual(preview.summary.closestPairs[0].names, ["default-sample", "explicit-sample"]);

    const projectReports = projects.commands.map(cmd => run(cmd, cwd, { ...env, CHECKER: projects.checker }, 2));
    assert.match(projectReports[0], /Needs attention/);
    assert.match(projectReports[0], /missing\.js/);
    const report = JSON.parse(projectReports[1]);
    assert.equal(report.status, "Needs attention");
    assert.ok(report.findings.some(f => f.message.includes("missing.js")));
  }
});

const projectSkill = path.join(__dirname, "..", "skills", "audit-project-health");

test("DOC-03 published path instructions accept a linked skill and refuse a project-scope copy", t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "documented install shapes "));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const project = path.join(temp, "sample project");
  const copied = path.join(temp, "copied skill");
  const linked = path.join(temp, "linked skill");
  const local = path.join(project, ".agents", "skills", "audit-project-health");
  fs.mkdirSync(project);
  fs.cpSync(projectSkill, copied, { recursive: true });
  fs.symlinkSync(copied, linked, process.platform === "win32" ? "junction" : "dir");
  fs.writeFileSync(path.join(project, "README.md"), "# Sample\n");

  const copy = readInstructions(copied, project);
  const link = readInstructions(linked, project);
  assert.equal(link.checker, copy.checker);
  assert.match(link.text, /Resolve the real path of that folder/);
  assert.match(link.text, /Stop if the resolved scanner is outside the resolved skill folder or inside the project/);
  assert.match(link.text, /The scanner is inside the project you asked me to check\. Use a trusted copy of the skill outside that project, then retry\./);
  const output = run(link.commands[1], temp, { ...process.env, CHECKER: link.checker, PROJECT: project,
    PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH });
  assert.equal(JSON.parse(output).status, "Healthy");

  fs.cpSync(projectSkill, local, { recursive: true });
  assert.throws(() => readInstructions(local, project), /scanner must be outside the project/);
  const planted = path.join(temp, "skill with escaping scanner");
  fs.mkdirSync(planted);
  fs.copyFileSync(path.join(projectSkill, "SKILL.md"), path.join(planted, "SKILL.md"));
  fs.symlinkSync(path.join(local, "scripts"), path.join(planted, "scripts"),
    process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => readInstructions(planted, project), /scanner must belong to the trusted skill/);
});

test("DOC-09 published commands explain how to run from a fresh shell", t => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "documented absolute paths "));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  fs.writeFileSync(path.join(project, "README.md"), "# Sample\n");
  const { checker, text } = readInstructions(projectSkill, project);
  assert.match(text, /Set `PROJECT` and `CHECKER` in the same command as the run, or write their absolute paths directly in the `node` line\./);
  const env = { ...process.env };
  delete env.CHECKER;
  delete env.PROJECT;
  const result = spawnSync(process.execPath, [checker, "--path", project, "--json"], { env, encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, "Healthy");
});
