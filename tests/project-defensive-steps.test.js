"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { auditProject, humanReport } = require("../skills/audit-project-health/scripts/audit-project");
const { cli, fixture, put } = require("./support/round3b-project");

test("TEST-12 terminal output escapes DEL, C1, and directional controls", t => {
  const { root } = fixture(t, { "app.js": 'require("./sample\u007f\u0085\u202e");' });
  const report = auditProject({ path: root });
  assert.match(report.findings[0].message, /\u007f\u0085\u202e/u);
  const displayed = humanReport(report);
  assert.doesNotMatch(displayed, /[\u007f\u0085\u202e]/u);
  assert.match(displayed, /\\u007f\\u0085\\u202e/u);
});

test("TEST-12 CLI usage diagnostics escape controls from arguments", t => {
  const { home } = fixture(t);
  const result = cli(home, ["--unknown\u007f\u0085\u202e"]);
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.doesNotMatch(result.stderr, /[\u007f\u0085\u202e]/u);
  assert.match(result.stderr, /Unknown option: --unknown\\u007f\\u0085\\u202e/u);
});

test("TEST-12 CLI refuses home, an ancestor, a home alias and the filesystem root before listing", t => {
  const { root: project, home: sandbox } = fixture(t);
  const home = path.join(sandbox, "home");
  const child = path.join(home, "sample");
  put(child, "README.md", "");
  const alias = path.join(sandbox, "alternate-home");
  fs.symlinkSync(home, alias, "junction");
  const targets = [home, sandbox, alias, path.parse(home).root];
  const preload = put(project, "avoid-listing.cjs", `
    const fs = require("node:fs");
    const readdir = fs.readdirSync;
    const forbidden = new Set(${JSON.stringify(targets.map(target => fs.realpathSync(target)))});
    fs.readdirSync = (folder, ...args) => {
      if (forbidden.has(folder)) throw new Error("Fixture blocked a listing");
      return readdir(folder, ...args);
    };
  `);
  for (const target of targets) {
    const result = cli(home, ["--path", target, "--json"], ["--require", preload]);
    assert.ifError(result.error);
    assert.equal(result.status, 1, target);
    assert.equal(result.stderr, "", target);
    const report = JSON.parse(result.stdout);
    assert.deepEqual(report.findings.map(item => item.code), ["project-root-refused"], target);
    assert.equal(report.fileCount, 0, target);
  }
  assert.equal(cli(home, ["--path", child], ["--require", preload]).status, 0);
});

for (const [type, filename, content] of [
  ["source reader", "app.js", "void 0;\n"],
  ["ZIP signature reader", "slides.key", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x21])],
]) {
  test("TEST-12 " + type + " requests a no-follow open",
    { skip: !fs.constants.O_NOFOLLOW }, t => {
      const { root } = fixture(t, { [filename]: content });
      const target = path.join(root, filename);
      const open = fs.openSync;
      const flags = [];
      t.mock.method(fs, "openSync", (file, mode, ...args) => {
        if (file === target) flags.push(mode);
        return open(file, mode, ...args);
      });
      auditProject({ path: root });
      assert.equal(flags.length, 1);
      assert.equal(flags[0] & fs.constants.O_NOFOLLOW, fs.constants.O_NOFOLLOW);
    });

  test("TEST-12 " + type + " checks the real path before opening", t => {
    const { root } = fixture(t, { [filename]: content });
    const target = path.join(root, filename);
    const realpath = fs.realpathSync;
    const open = fs.openSync;
    let checked = 0;
    let opened = 0;
    t.mock.method(fs, "realpathSync", (file, ...args) => {
      if (file !== target) return realpath(file, ...args);
      checked++;
      return path.join(root, "different-file");
    });
    t.mock.method(fs, "openSync", (file, ...args) => {
      if (file === target) opened++;
      return open(file, ...args);
    });
    auditProject({ path: root });
    assert.equal(checked, 1);
    assert.equal(opened, 0);
  });

  for (const field of ["dev", "ino"]) {
    test("TEST-12 " + type + " checks the opened file " + field + " before reading", t => {
      const { root } = fixture(t, { [filename]: content });
      const target = path.join(root, filename);
      const open = fs.openSync;
      const stat = fs.fstatSync;
      const read = fs.readSync;
      const close = fs.closeSync;
      let descriptor;
      let checked = 0;
      let readCount = 0;
      t.mock.method(fs, "openSync", (file, ...args) => {
        const fd = open(file, ...args);
        if (file === target) descriptor = fd;
        return fd;
      });
      t.mock.method(fs, "fstatSync", (fd, ...args) => {
        const result = stat(fd, ...args);
        if (fd === descriptor) {
          checked++;
          const one = typeof result[field] === "bigint" ? 1n : 1;
          result[field] = result[field] === one ? one + one : one;
        }
        return result;
      });
      t.mock.method(fs, "readSync", (fd, ...args) => {
        if (fd === descriptor) readCount++;
        return read(fd, ...args);
      });
      t.mock.method(fs, "closeSync", (...args) => {
        if (args[0] === descriptor) descriptor = undefined;
        return close(...args);
      });
      auditProject({ path: root });
      assert.equal(checked, 1);
      assert.equal(readCount, 0);
    });
  }
}

test("TEST-12 the large-file rule excludes oversized protected names and ZIP .key documents", t => {
  const large = Buffer.alloc(1_048_577, 65);
  const zipped = Buffer.from(large);
  zipped.writeUInt32BE(0x504b0304);
  const { root } = fixture(t, { ".env": large, "slides.key": zipped });
  const findingCode = "large-project-files";
  const report = auditProject({ path: root });
  assert.ok(report.findings.some(item => item.code === "secret-files-present" && item.file === ".env"));
  assert.ok(report.notices.some(item => item.code === "zip-key-document"));
  assert.equal(report.findings.some(item => item.code === findingCode), false);
  put(root, "figure.png", large);
  assert.ok(auditProject({ path: root }).findings.some(item => item.code === findingCode && item.file === "figure.png"));
});
