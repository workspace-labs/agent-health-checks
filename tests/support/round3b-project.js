"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const checker = path.resolve(__dirname, "../../skills/audit-project-health/scripts/audit-project.js");
const manifest = properties => JSON.stringify({ scripts: { test: "node --test" }, ...properties });

function put(root, relative, content) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}

function fixture(t, files = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "project-regression-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, "sample-project");
  for (const [name, content] of Object.entries({ "README.md": "", ...files })) {
    if (content !== null) put(root, name, content);
  }
  fs.mkdirSync(root, { recursive: true });
  return { root, home };
}

function cli(home, options, nodeOptions = []) {
  return spawnSync(process.execPath, [...nodeOptions, checker, ...options], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
    encoding: "utf8", timeout: 10_000,
  });
}

module.exports = { checker, cli, fixture, manifest, put };
