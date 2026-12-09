"use strict";

const { watchFileReads } = require("./support/project-reads");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const checker = require.resolve("../skills/audit-project-health/scripts/audit-project");
const { auditProject } = require(checker);

function project(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "health-project-files-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const filename = path.join(root, name);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, content);
  }
  return root;
}

function hasFinding(root, code) {
  return auditProject({ projectPath: root }).findings.some(finding => finding.code === code);
}

test("configuration templates are ordinary files and a real environment file is flagged", t => {
  const files = { "README.md": "", "app.js": "" };
  for (const suffix of ["example", "sample", "template", "dist"]) files[".env." + suffix] = "sample\n";
  const root = project(t, files);
  assert.equal(auditProject({ projectPath: root }).status, "Healthy");
  fs.writeFileSync(path.join(root, ".env"), "fixture\n");
  const report = auditProject({ projectPath: root });
  assert.equal(report.status, "Needs attention");
  assert.deepEqual(report.findings.map(f => [f.code, f.file]), [["secret-files-present", ".env"]]);
});

test("only the .key format check can open a protected regular file and every secret path is identified", t => {
  const names = [".env", ".npmrc", ".netrc", ".pypirc", ".git-credentials", "config/credentials.json",
    "id_ecdsa", "id_dsa", ".aws/credentials", "store.keystore", "store.jks", "public.pem", "talk.key",
    "id_rsa", "id_ed25519", "keys.pfx", "keys.p12"];
  const root = project(t, Object.fromEntries(names.map(name => [name, "PRIVATE-FIXTURE-CONTENTS"])));
  fs.writeFileSync(path.join(root, "README.md"), "readme");
  fs.writeFileSync(path.join(root, "credentials"), "ordinary");
  const watched = new Set(names.map(name => path.join(fs.realpathSync(root), name)));
  const read = [];
  watchFileReads(t, filename => { if (watched.has(filename)) read.push(filename); });
  const report = auditProject({ projectPath: root });
  assert.deepEqual(read, [path.join(fs.realpathSync(root), "talk.key")]);
  assert.equal(report.totalBytes, Buffer.byteLength("readme") + Buffer.byteLength("ordinary"));
  assert.equal(report.status, "Needs attention");
  assert.equal(report.findings.length, 1);
  const finding = report.findings[0];
  assert.equal(finding.code, "secret-files-present");
  assert.equal(finding.message, names.length + " secret-like files are present in the project tree; contents were not read.");
  assert.equal(finding.file, [...names].sort()[0]);
  assert.equal(finding.verify, "Confirm ignore rules and version-control status without printing secret values. " +
    "The checker protects a fixed list of file names. Other secret files, such as a randomly named cloud " +
    "service-account key, are read as ordinary text and are never reported as secret files. " +
    "An .npmrc can hold a registry token. Files: " + [...names].sort().join(", ") + ".");
  assert.ok(!JSON.stringify(report).includes("PRIVATE-FIXTURE-CONTENTS"));
});

test("a ZIP-signed .key file is named once as a document, even when large", t => {
  const document = Buffer.alloc(1024 * 1024 + 1, 65);
  Buffer.from([0x50, 0x4b, 0x03, 0x04]).copy(document);
  const root = project(t, { "README.md": "", "app.js": "", "talk.key": document });
  const report = auditProject({ projectPath: root });
  assert.equal(report.status, "Healthy");
  const named = report.notices.filter(item => item.message.includes("talk.key"));
  assert.equal(named.length, 1);
  assert.match(named[0].message, /ZIP/i);
  assert.equal(named[0].actionable, false);
  assert.equal(report.totalBytes, 0);
});

test("a .key directory is still a package folder and a PEM .key file stays protected", t => {
  const root = project(t, { "README.md": "", "app.js": "", "slides.key/index.txt": "package" });
  const clean = auditProject({ projectPath: root });
  assert.equal(clean.status, "Healthy");
  assert.equal(clean.notices.some(n => n.message.includes("slides.key")), false);
  fs.writeFileSync(path.join(root, "private.key"), "-----BEGIN PRIVATE KEY-----\nfixture only\n");
  const report = auditProject({ projectPath: root });
  assert.deepEqual(report.findings.map(f => [f.code, f.file, f.severity]), [["secret-files-present", "private.key", "high"]]);
  assert.ok(!JSON.stringify(report).includes("BEGIN PRIVATE"));
});

test("a key format probe reads only the first four bytes and never fingerprints their values", t => {
  const key = "case.KEY";
  const root = project(t, { "README.md": "", "app.js": "", [key]: "ABCDprivate-tail" });
  const target = path.join(fs.realpathSync(root), key);
  const open = fs.openSync;
  const read = fs.readSync;
  const close = fs.closeSync;
  let keyFd;
  const reads = [];
  t.mock.method(fs, "openSync", (filename, ...args) => {
    const fd = open(filename, ...args);
    if (filename === target) keyFd = fd;
    return fd;
  });
  t.mock.method(fs, "readSync", (fd, buffer, offset, length, position) => {
    if (fd === keyFd) reads.push([position, length]);
    return read(fd, buffer, offset, length, position);
  });
  t.mock.method(fs, "closeSync", fd => {
    if (fd === keyFd) keyFd = undefined;
    return close(fd);
  });
  const before = auditProject({ projectPath: root });
  assert.deepEqual(reads, [[0, 4]]);
  fs.writeFileSync(target, "WXYZanother-tail");
  const after = auditProject({ projectPath: root });
  assert.deepEqual(reads, [[0, 4], [0, 4]]);
  assert.equal(keyFd, undefined);
  assert.equal(before.digest, after.digest);
  assert.deepEqual(before.findings, after.findings);
  assert.doesNotMatch(JSON.stringify(after), /WXYZ|another-tail/);
});

test("truncated, near-match and unreadable .key files remain protected", t => {
  const root = project(t, { "README.md": "", "short.key": Buffer.from([0x50, 0x4b, 0x03]),
    "near.key": Buffer.from([0x50, 0x4b, 0x03, 0x05]), "denied.key": Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    ".env.production.key": Buffer.from([0x50, 0x4b, 0x03, 0x04]) });
  const open = fs.openSync;
  const opened = [];
  t.mock.method(fs, "openSync", (filename, ...args) => {
    opened.push(path.basename(filename));
    if (path.basename(filename) === "denied.key") throw new Error("simulated denial");
    return open(filename, ...args);
  });
  const report = auditProject({ projectPath: root });
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].code, "secret-files-present");
  assert.match(report.findings[0].verify, /Files: \.env\.production\.key, denied\.key, near\.key, short\.key\./);
  assert.ok(!opened.includes(".env.production.key"));
  assert.ok(!report.notices.some(n => /\.key\b/.test(n.message)));
});

test("the supported README spellings count only at the project root", t => {
  for (const name of ["README.md", "README.markdown", "rEaDmE.Md", "ReadMe.TxT", "README.RST", "readme"]) {
    const root = project(t, { [name]: "", "app.js": "" });
    assert.equal(hasFinding(root, "missing-readme"), false, name);
  }
  const root = project(t, { "docs/README.md": "", "README.md.bak": "", "README.html": "" });
  assert.equal(hasFinding(root, "missing-readme"), true);
});

test("npm shrinkwrap satisfies dependency locking and an absent lock still reports", t => {
  const manifest = JSON.stringify({ dependencies: { example: "1" }, scripts: { test: "node --test" } });
  for (const lock of ["package-lock.json", "npm-shrinkwrap.json", ""]) {
    const files = { "README.md": "", "package.json": manifest };
    if (lock) files[lock] = "{}";
    assert.equal(hasFinding(project(t, files), "missing-lockfile"), !lock, lock);
  }
});

test("only npm's placeholder and missing test commands trigger the test-script finding", t => {
  for (const [command, missing] of [
    ["node --test || exit 1", false], ["node --test", false],
    ['echo "Error: no test specified" && exit 1', true],
    ['node --test && echo "no test specified" || exit 1', false],
    [" ", true], [undefined, true],
  ]) {
    const root = project(t, { "README.md": "", "package.json": JSON.stringify({ scripts: { test: command } }) });
    assert.equal(hasFinding(root, "missing-test-script"), missing, command);
  }
});

test("desktop metadata leaves inventory, fingerprint and findings unchanged at any depth", t => {
  const root = project(t, { "README.md": "", "src/app.js": "module.exports = 1;" });
  const before = auditProject({ projectPath: root });
  for (const name of [".DS_Store", "src/Thumbs.db", "src/desktop.ini"]) {
    fs.writeFileSync(path.join(root, name), "ignored");
  }
  const after = auditProject({ projectPath: root });
  for (const key of ["digest", "fileCount", "totalBytes", "findings", "notices"]) {
    assert.deepEqual(after[key], before[key], key);
  }
  fs.writeFileSync(path.join(root, "src/app.js"), "module.exports = 2;");
  assert.notEqual(auditProject({ projectPath: root }).digest, before.digest);
});

test("Czech and Estonian audits use the same code-unit order and finding IDs", t => {
  // Czech sorts the digraph ch after h. The language-independent order puts ch first.
  const root = project(t, { "ch.js": "require('./absent');", "h.js": "require('./absent');", "README.md": "" });
  function report(locale) {
    const cli = spawnSync(process.execPath, [checker, "--path", root, "--json"], {
      encoding: "utf8", env: { ...process.env, LC_ALL: locale, LANG: locale },
    });
    assert.equal(cli.status, 2, cli.stderr);
    return JSON.parse(cli.stdout);
  }
  const cs = report("cs_CZ.UTF-8");
  const et = report("et_EE.UTF-8");
  for (const key of ["digest", "findings", "notices"]) assert.deepEqual(cs[key], et[key], key);
  assert.deepEqual(cs.findings.map(f => f.file), ["ch.js", "h.js"]);
});
