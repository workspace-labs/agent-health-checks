"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");

const repository = path.resolve(__dirname, "..");
const readme = fs.readFileSync(path.join(repository, "README.md"), "utf8");

function temporaryHome(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "checker readme ")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return {
    home,
    env: { ...process.env, HOME: home, USERPROFILE: home },
  };
}

test("TEST-11 the README project command checks a synthetic project from the clone", t => {
  const [command] = [...readme.matchAll(/^node (\S+\/audit-project\.js) --path (\S+)\r?$/gm)];
  assert.ok(command, "README must publish the Project Checker command");
  const [, checker, placeholder] = command;
  assert.equal(placeholder, "/absolute/project/path");
  const { home, env } = temporaryHome(t);
  const project = path.join(home, "sample project");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "README.md"), "# Sample project\n");
  fs.writeFileSync(path.join(project, "app.js"), 'require("./absent");\n');

  const result = spawnSync(process.execPath, [checker, "--path", project], {
    cwd: repository, env, encoding: "utf8", timeout: 10_000,
  });
  assert.ifError(result.error);
  assert.equal(result.stderr, "");
  assert.equal(result.status, 2);
  assert.match(result.stdout, /^Project Checker[^\n]*sample project\nNeeds attention/u);
  assert.match(result.stdout, /Relative import does not resolve: "\.\/absent"/u);
});

test("TEST-11 the README macOS and Linux install block copies both skills and refuses overwrite",
  { skip: process.platform === "win32" }, t => {
    const blocks = [...readme.matchAll(/^\*\*macOS or Linux\*\*\s+```sh\r?\n([\s\S]+?)^```\r?$/gm)];
    assert.equal(blocks.length, 1);
    const { home, env } = temporaryHome(t);
    const install = () => {
      const result = spawnSync("sh", ["-c", blocks[0][1]], {
        cwd: repository, env, encoding: "utf8", timeout: 10_000,
      });
      assert.ifError(result.error);
      return result;
    };

    const first = install();
    assert.equal(first.status, 0, first.stderr);
    const destination = path.join(home, ".claude", "skills");
    const packages = [["audit-agent-skills", "audit-skills.js"], ["audit-project-health", "audit-project.js"]];
    for (const [name, script] of packages) {
      for (const file of ["SKILL.md", "scripts/" + script]) {
        const expected = fs.readFileSync(path.join(repository, "skills", name, file));
        assert.deepEqual(fs.readFileSync(path.join(destination, name, file)), expected, name + "/" + file);
      }
      fs.writeFileSync(path.join(destination, name, "SKILL.md"), "Preserve " + name);
    }

    const second = install();
    assert.equal(second.status, 1);
    assert.equal(second.stderr.trimEnd(), "Already exists: " + path.join(destination, packages[0][0]));
    for (const [name] of packages) {
      assert.equal(fs.readFileSync(path.join(destination, name, "SKILL.md"), "utf8"), "Preserve " + name);
    }
  });
