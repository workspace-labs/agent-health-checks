"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { auditProject } = require("../skills/audit-project-health/scripts/audit-project");
const { watchFileReads } = require("./support/project-reads");

function project(t, files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "doctor-protected-names-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, contents] of Object.entries({ "README.md": "", "tool.js": "", ...files })) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }
  return root;
}

// A minimal ordinary Git index, with extended flags enabled for the v3 fixture.
function gitIndex(version, names, { extension, hash = "sha1" } = {}) {
  const hashBytes = hash === "sha256" ? 32 : 20;
  const header = Buffer.alloc(12);
  header.write("DIRC");
  header.writeUInt32BE(version, 4);
  header.writeUInt32BE(names.length, 8);
  const entries = names.map(name => {
    const bytes = Buffer.from(name);
    const fixed = 42 + hashBytes + (version === 3 ? 2 : 0);
    const entry = Buffer.alloc(Math.ceil((fixed + bytes.length + 1) / 8) * 8, 0);
    entry.writeUInt32BE(0o100644, 24);
    const flags = 40 + hashBytes;
    entry.fill(0x58, 40, flags); // Object ID is deliberately distinct from the names.
    entry.writeUInt16BE(Math.min(bytes.length, 0xfff) | (version === 3 ? 0x4000 : 0), flags);
    if (version === 3) entry.writeUInt16BE(0x4000, flags + 2);
    bytes.copy(entry, fixed);
    return entry;
  });
  const body = Buffer.concat([header, ...entries, ...(extension ? [extension] : [])]);
  return Buffer.concat([body, createHash(hash).update(body).digest()]);
}

function checkProtected(root, status, names, ignored = []) {
  const report = auditProject({ projectPath: root });
  const findings = report.findings.filter(f => f.code === "secret-files-present");
  const notices = report.notices.filter(n => n.code === "secret-file-ignored");
  assert.equal(report.status, status);
  assert.deepEqual(findings.map(f => [f.file, f.severity, f.confidence]), names.length ?
    [[names[0], status === "Watch" ? "medium" : "high", "likely"]] : []);
  assert.deepEqual(notices, ignored.length ? [{
    code: "secret-file-ignored", actionable: false,
    paths: ignored,
    message: `${ignored.length} protected ${ignored.length === 1 ? "file" : "files"} ignored by Git and not tracked; contents were not read: ${ignored.join(", ")}.`,
  }] : []);
  assert.doesNotMatch(JSON.stringify(report), /PROTECTED_FIXTURE_VALUE|XXXXXXXX/);
  return report;
}

test("SRC-01 an ignored .env stays unread and is named in a quiet note without .git", t => {
  const root = project(t, {
    ".gitignore": ".env*\n", ".env.development": "PROTECTED_FIXTURE_VALUE", ".env.local": "PROTECTED_FIXTURE_VALUE",
  });
  const opened = [];
  watchFileReads(t, file => opened.push(file));
  checkProtected(root, "Healthy", [], [".env.development", ".env.local"]);
  assert.ok(!opened.some(file => path.basename(file).startsWith(".env.")));
});

for (const version of [2, 3]) {
  test(`SRC-01 Git index v${version} keeps a tracked-then-ignored file high and names an untracked one`, t => {
    const root = project(t, {
      ".gitignore": ".env*\n", ".env": "PROTECTED_FIXTURE_VALUE", ".env.local": "PROTECTED_FIXTURE_VALUE",
      ".git/index": gitIndex(version, [".env", "README.md"]),
    });
    checkProtected(root, "Needs attention", [".env"], [".env.local"]);
  });
}

test("SRC-01 a nested Git ignore pattern can name an untracked file with a SHA-256 index", t => {
  const root = project(t, {
    "config/.gitignore": "*.env\n", "config/local.env": "PROTECTED_FIXTURE_VALUE",
    ".git/index": gitIndex(2, ["README.md"], { hash: "sha256" }),
  });
  checkProtected(root, "Healthy", [], ["config/local.env"]);
});

for (const [listed, onDisk] of [["Prod.env", "prod.env"], ["prod.env", "Prod.env"]]) {
  test(`SRC-01 a case-only change from ${listed} to ${onDisk} follows the volume's case behavior`, t => {
    const root = project(t, {
      ".gitignore": "*.env\n", [onDisk]: "PROTECTED_FIXTURE_VALUE", ".git/index": gitIndex(2, [listed]),
    });
    if (fs.existsSync(path.join(root, listed))) checkProtected(root, "Needs attention", [onDisk]);
    else checkProtected(root, "Healthy", [], [onDisk]);
  });
}

for (const [kind, index] of [
  ["v4", gitIndex(4, [])],
  ["malformed", gitIndex(2, [".env"]).subarray(0, 42)],
  ["too large", Buffer.alloc(16 * 1024 * 1024 + 1)],
  ["split index", gitIndex(2, [], { extension: Buffer.from([0x6c, 0x69, 0x6e, 0x6b, 0, 0, 0, 0]) })],
]) {
  test(`SRC-01 an ignored .env stays high when the index is ${kind}`, t => {
    const root = project(t, { ".gitignore": ".env\n", ".env": "PROTECTED_FIXTURE_VALUE", ".git/index": index });
    const opened = [];
    watchFileReads(t, file => opened.push(file));
    checkProtected(root, "Needs attention", [".env"]);
    assert.ok(!opened.includes(path.join(root, ".env")));
    if (kind === "too large") assert.ok(!opened.includes(path.join(root, ".git", "index")));
  });
}

for (const linked of [".git", ".git/index"]) {
  test(`SRC-01 index lookup refuses a link at ${linked}`, { skip: process.platform === "win32" }, t => {
    const root = project(t, {
      ".gitignore": ".env\n", ".env": "PROTECTED_FIXTURE_VALUE", ".cache/index": gitIndex(2, []),
    });
    if (linked === ".git/index") fs.mkdirSync(path.join(root, ".git"));
    fs.symlinkSync(linked === ".git" ? path.join(root, ".cache") : path.join(root, ".cache", "index"),
      path.join(root, linked));
    const opened = [];
    watchFileReads(t, file => opened.push(file));
    checkProtected(root, "Needs attention", [".env"]);
    assert.ok(!opened.includes(path.join(root, ".git", "index")));
    assert.ok(!opened.includes(path.join(root, ".cache", "index")));
  });
}

test("SRC-01 an ignored .env stays high when the regular index is unreadable", t => {
  const root = project(t, { ".gitignore": ".env\n", ".env": "PROTECTED_FIXTURE_VALUE", ".git/index": gitIndex(2, []) });
  watchFileReads(t, file => {
    if (file === path.join(root, ".git", "index")) throw Object.assign(new Error("denied"), { code: "EACCES" });
  });
  checkProtected(root, "Needs attention", [".env"]);
});

test("SRC-01 an .env without an ignore rule remains high", t => {
  const root = project(t, { ".env": "PROTECTED_FIXTURE_VALUE", ".git/index": gitIndex(2, []) });
  const opened = [];
  watchFileReads(t, file => opened.push(file));
  checkProtected(root, "Needs attention", [".env"]);
  assert.ok(!opened.includes(path.join(root, ".git", "index")));
});

test("SRC-01 expiry during an index read retains the protected-file finding", t => {
  const names = Array.from({ length: 1100 }, (_, i) => `files/record-${i.toString().padStart(4, "0")}.txt`);
  const root = project(t, { ".gitignore": ".env\n", ".env": "PROTECTED_FIXTURE_VALUE", ".git/index": gitIndex(2, names) });
  const index = path.join(root, ".git", "index");
  const open = fs.openSync;
  const read = fs.readSync;
  let indexFd;
  let indexReads = 0;
  let clock = 1000;
  t.mock.method(Date, "now", () => clock);
  t.mock.method(performance, "now", () => clock);
  t.mock.method(process, "cpuUsage", () => ({ user: clock * 1000, system: 0 }));
  t.mock.method(fs, "openSync", (file, ...args) => {
    const fd = open(file, ...args);
    if (file === index) indexFd = fd;
    return fd;
  });
  t.mock.method(fs, "readSync", (fd, ...args) => {
    if (fd === indexFd) {
      indexReads++;
      clock += 1601;
    }
    return read(fd, ...args);
  });
  const report = checkProtected(root, "Needs attention", [".env"]);
  assert.equal(indexReads, 1);
  assert.ok(report.notices.some(n => n.code === "scan-limit"));
});

test("PKG-10 .npmrc and debug.keystore stay named and unopened at medium severity", t => {
  const root = project(t, { ".npmrc": "PROTECTED_FIXTURE_VALUE", "native/debug.keystore": "PROTECTED_FIXTURE_VALUE" });
  const opened = [];
  watchFileReads(t, file => opened.push(file));
  const report = checkProtected(root, "Watch", [".npmrc"]);
  assert.match(report.findings[0].verify, /registry token/);
  assert.match(report.findings[0].verify, /native\/debug\.keystore/);
  assert.ok(!opened.some(file => file.endsWith(".npmrc") || file.endsWith(".keystore")));
});

test("PKG-10 a release key alongside .npmrc keeps the finding high", t => {
  const root = project(t, { ".npmrc": "save-exact=true", "native/release.keystore": "PROTECTED_FIXTURE_VALUE" });
  checkProtected(root, "Needs attention", [".npmrc"]);
});

test("SAFE-8 *.env is protected, template names stay readable, and the fixed list is disclosed", t => {
  const ordinary = ["example.env", "sample.dev.env", "template.env", "identity-8b51.json"];
  const root = project(t, {
    ...Object.fromEntries(ordinary.map(name => [name, "{}"])), "config/prod.env": "PROTECTED_FIXTURE_VALUE",
  });
  const opened = [];
  watchFileReads(t, file => opened.push(path.relative(root, file).split(path.sep).join("/")));
  const report = checkProtected(root, "Needs attention", ["config/prod.env"]);
  assert.match(report.findings[0].verify, /fixed list of file names/);
  assert.match(report.findings[0].verify, /cloud service-account key.*read as ordinary text.*never reported as secret files/);
  assert.ok(!opened.includes("config/prod.env"));
  assert.ok(ordinary.every(name => opened.includes(name)));
});
