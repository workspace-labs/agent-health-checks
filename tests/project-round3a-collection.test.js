"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { auditProject } = require("../skills/audit-project-health/scripts/audit-project");

function project(t, files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "checker-collection-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [relative, contents] of Object.entries({ "README.md": "", ...files })) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }
  return root;
}

function filesystemError(code) {
  return Object.assign(new Error("fixture filesystem error"), { code });
}

function codes(items) {
  return items.map(item => item.code).sort();
}

function scan(t, fixture, root) {
  const report = auditProject({ projectPath: root });
  const exit = report.statusKey === "attention" ? 2 : report.statusKey === "unavailable" ? 1 : 0;
  t.diagnostic(`${fixture}: ${report.status}; CLI exit ${exit}; findings [${codes(report.findings)}]; notices [${codes(report.notices)}]; unjudged [${report.scan.unjudgedSources}]`);
  return report;
}

const riskySource = "require('./missing');\neval(value);\ntry { call(); } catch {}\n";

test("SAFE-2 groups listed entries with failed lstat calls and names unread source", t => {
  const extra = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`src/data-${i}.txt`, ""]));
  const root = project(t, { "src/app.js": riskySource, "src/deep/index.js": "", ...extra });
  const allowed = scan(t, "SAFE-2 readable control", root);
  const lstat = fs.lstatSync;
  t.mock.method(fs, "lstatSync", (file, ...args) => {
    if (file === path.join(root, "src/deep")) throw filesystemError("ENAMETOOLONG");
    if (file === path.join(root, "src/app.js") || file.startsWith(path.join(root, "src/data-"))) {
      throw filesystemError("EACCES");
    }
    return lstat(file, ...args);
  });
  const report = scan(t, "SAFE-2 EACCES and ENAMETOOLONG", root);
  assert.equal(allowed.status, "Needs attention");
  assert.deepEqual(codes(allowed.findings), ["broken-relative-import", "dynamic-code-execution", "empty-catch"]);
  assert.equal(report.status, "Watch");
  assert.deepEqual(codes(report.findings), ["source-not-read", "unreadable-entry"]);
  assert.deepEqual(report.scan.unjudgedSources, ["src/app.js"]);
  const notices = report.notices.filter(notice => notice.code === "unreadable-entry");
  assert.equal(notices.length, 1);
  assert.equal(notices[0].count, 12);
  assert.match(notices[0].message, /EACCES/);
  assert.match(notices[0].message, /ENAMETOOLONG/);
  assert.match(notices[0].message, /src\/deep/);
  assert.match(notices[0].message, /src\/app\.js/);
  assert.equal((notices[0].message.match(/src\//g) || []).length, 10);
});

test("OUT-6 groups a denied directory listing with files from a listable directory", t => {
  const root = project(t, { "closed/item.js": "", "src/app.js": riskySource });
  const readdir = fs.readdirSync;
  const lstat = fs.lstatSync;
  t.mock.method(fs, "readdirSync", (directory, ...args) => {
    if (directory === path.join(root, "closed")) throw filesystemError("EPERM");
    return readdir(directory, ...args);
  });
  t.mock.method(fs, "lstatSync", (file, ...args) => {
    if (file === path.join(root, "src/app.js")) throw filesystemError("EACCES");
    return lstat(file, ...args);
  });
  const report = scan(t, "OUT-6 unreadable entries", root);
  assert.equal(report.status, "Watch");
  assert.deepEqual(codes(report.findings), ["source-not-read", "unreadable-entry"]);
  assert.deepEqual(report.scan.unjudgedSources, ["src/app.js"]);
  const notices = report.notices.filter(notice => notice.code === "unreadable-entry");
  assert.equal(notices.length, 1);
  assert.equal(notices[0].count, 2);
  assert.match(notices[0].message, /closed \(EPERM\)/);
  assert.match(notices[0].message, /src\/app\.js \(EACCES\)/);
});

test("SAFE-2 and OUT-6 leave ENOENT races quiet in each scan phase", t => {
  const root = project(t, { "gone/item.js": "", "closed/item.js": "", "gone.js": "", "opened.js": "" });
  const lstat = fs.lstatSync;
  const readdir = fs.readdirSync;
  const open = fs.openSync;
  t.mock.method(fs, "lstatSync", (file, ...args) => {
    if (file === path.join(root, "gone") || file === path.join(root, "gone.js")) throw filesystemError("ENOENT");
    return lstat(file, ...args);
  });
  t.mock.method(fs, "readdirSync", (directory, ...args) => {
    if (directory === path.join(root, "closed")) throw filesystemError("ENOENT");
    return readdir(directory, ...args);
  });
  t.mock.method(fs, "openSync", (file, ...args) => {
    if (file === path.join(root, "opened.js")) throw filesystemError("ENOENT");
    return open(file, ...args);
  });
  const report = scan(t, "SAFE-2/OUT-6 ENOENT control", root);
  assert.equal(report.status, "Healthy");
  assert.deepEqual(report.scan.unjudgedSources, []);
  assert.deepEqual(codes(report.notices), ["code-coverage"]);
});

test("SAFE-5 discloses a source skipped for a zero byte and still judges plain source", t => {
  const plain = scan(t, "SAFE-5 plain source control", project(t, { "app.js": `// valid source\n${riskySource}` }));
  const skipped = scan(t, "SAFE-5 zero byte in a JS comment", project(t, { "app.js": `// zero \0 byte\n${riskySource}` }));
  assert.equal(plain.status, "Needs attention");
  assert.deepEqual(codes(plain.findings), ["broken-relative-import", "dynamic-code-execution", "empty-catch"]);
  assert.equal(skipped.status, "Watch");
  assert.deepEqual(codes(skipped.findings), ["source-not-read"]);
  assert.deepEqual(skipped.scan.unjudgedSources, ["app.js"]);
});

function transportStream(packets, filler) {
  const data = Buffer.alloc(packets * 188, filler);
  for (let offset = 0; offset < data.length; offset += 188) data[offset] = 0x47;
  return data;
}

test("SAFE-5 MPEG transport stream controls stay quiet above and below the per-file bound", t => {
  const small = scan(t, "SAFE-5 h1 small MPEG-TS", project(t, { "intro.ts": transportStream(4, 0) }));
  const large = scan(t, "SAFE-5 h2 oversized MPEG-TS", project(t, { "intro.ts": transportStream(3000, 0xff) }));
  const brokenSync = transportStream(4, 0);
  brokenSync[188] = 0;
  const notVideo = scan(t, "SAFE-5 TypeScript with a zero byte and broken sync pattern", project(t, { "app.ts": brokenSync }));
  for (const report of [small, large]) {
    assert.equal(report.status, "Healthy");
    assert.deepEqual(report.findings, []);
    assert.deepEqual(report.scan.unjudgedSources, []);
  }
  assert.equal(notVideo.status, "Watch");
  assert.deepEqual(codes(notVideo.findings), ["source-not-read"]);
  assert.deepEqual(notVideo.scan.unjudgedSources, ["app.ts"]);
});
