"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { auditProject, humanReport } = require("../skills/audit-project-health/scripts/audit-project");
const { terminalText } = require("../skills/audit-project-health/scripts/project-report");

function project(t, files = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "project-round2-")));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  for (const [name, contents] of Object.entries({ "README.md": "# Example", ...files })) {
    const destination = path.join(root, ...name.split("/"));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, contents);
  }
  return root;
}

function setHome(t, home, userProfile = home) {
  const variables = ["HOME", "USERPROFILE"];
  const original = variables.map(variable => process.env[variable]);
  t.after(() => variables.forEach((variable, index) => {
    if (original[index] === undefined) delete process.env[variable];
    else process.env[variable] = original[index];
  }));
  process.env.HOME = home;
  process.env.USERPROFILE = userProfile;
}

test("R11 counts omitted rule lines per ignore file without dropping earlier safe matches", t => {
  const rules = Array.from({ length: 999 }, (_, index) => `other-${index}/`);
  const root = project(t, {
    ".git/info/exclude": ["ignored/", ...rules, "seen/", "other-final/"].join("\n"),
    "ignored/app.js": "require('./absent');",
    "seen/app.js": "require('./absent');",
    "inner/.gitignore": [...rules, "ignored/", "seen/"].join("\n"),
    "inner/ignored/app.js": "require('./absent');",
    "inner/seen/app.js": "require('./absent');",
  });
  const report = auditProject({ path: root });
  assert.deepEqual(report.notices.filter(item => item.code === "ignore-lines-not-applied").map(item => item.message), [
    "2 lines past the 1,000-line limit in .git/info/exclude",
    "1 line past the 1,000-line limit in inner/.gitignore",
  ]);
  assert.deepEqual(report.findings.filter(item => item.code === "broken-relative-import").map(item => item.file), [
    "inner/seen/app.js", "seen/app.js",
  ]);
});

test("R11 an omitted negation cannot hide more files than the original ignore file", t => {
  const rules = Array.from({ length: 999 }, (_, index) => `other-${index}/`);
  const root = project(t, {
    ".gitignore": ["seen/", ...rules, "!seen/"].join("\n"),
    "seen/app.js": "require('./absent');",
  });
  const report = auditProject({ path: root });
  assert.ok(report.notices.some(item => item.code === "ignore-lines-not-applied"));
  assert.ok(report.findings.some(item => item.code === "broken-relative-import" && item.file === "seen/app.js"));
});

test("R12 the home guard refuses an alias by identity and accepts another volume identity", t => {
  const root = project(t, {
    "home/project/README.md": "# Inside home",
    "home-alias/README.md": "# Alias fixture",
    "other-volume/README.md": "# Another volume",
  });
  const home = path.join(root, "home");
  const alias = path.join(root, "home-alias");
  const otherVolume = path.join(root, "other-volume");
  setHome(t, home);
  const stat = fs.statSync;
  const list = fs.readdirSync;
  const listed = [];
  t.mock.method(fs, "statSync", (file, options) => {
    if (file === alias) return stat(home, options);
    if (file !== otherVolume) return stat(file, options);
    const other = stat(file, options);
    other.dev = options?.bigint ? 2n ** 60n : 2 ** 60;
    return other;
  });
  t.mock.method(fs, "readdirSync", (file, ...args) => {
    listed.push(file);
    assert.notEqual(file, alias);
    return list(file, ...args);
  });
  const refused = auditProject({ path: alias });
  assert.equal(refused.findings[0]?.code, "project-root-refused");
  assert.deepEqual(listed, []);
  assert.equal(auditProject({ path: path.join(home, "project") }).status, "Healthy");
  assert.equal(auditProject({ path: otherVolume }).status, "Healthy");
});

test("R12 macOS backing volume and home aliases are refused before listing", { skip: process.platform !== "darwin" }, t => {
  const root = project(t, { "home/project/README.md": "# Inside home" });
  const home = path.join(root, "home");
  const data = "/System/Volumes/Data";
  const dataHome = data + home;
  if (!fs.existsSync(dataHome)) return t.skip("home fixture does not have a backing-volume alias");
  setHome(t, home);
  const list = fs.readdirSync;
  const listed = [];
  const accepted = dataHome + "/project";
  t.mock.method(fs, "readdirSync", (file, ...args) => {
    listed.push(file);
    assert.equal(file, accepted); // Never traverse the host's volume, even when running against the baseline.
    return list(file, ...args);
  });
  for (const spelling of [data, data + root, dataHome]) {
    const refused = auditProject({ path: spelling });
    assert.equal(refused.findings[0]?.code, "project-root-refused");
  }
  assert.deepEqual(listed, []);
  assert.equal(auditProject({ path: accepted }).status, "Healthy");
});

test("R13 a missing HOME falls back to the account home", t => {
  const root = project(t, { "account-home/project/README.md": "# Inside home" });
  const realHome = path.join(root, "account-home");
  setHome(t, path.join(root, "missing-home"));
  t.mock.method(os, "userInfo", () => ({ homedir: realHome }));
  const fallback = auditProject({ path: path.join(realHome, "project") });
  assert.equal(fallback.status, "Healthy");
  assert.equal(fallback.notices.some(item => item.code === "home-not-resolved"), false);
  assert.equal(auditProject({ path: realHome }).findings[0]?.code, "project-root-refused");
});

test("R13 no home lookup still permits a normal scan and protects the filesystem root", t => {
  const root = project(t);
  const missing = path.join(root, "missing-home");
  setHome(t, missing);
  t.mock.method(os, "homedir", () => { throw new Error("fixture lookup error"); });
  t.mock.method(os, "userInfo", () => ({ homedir: missing }));
  const report = auditProject({ path: root });
  assert.equal(report.status, "Healthy");
  const expectedPolicy = process.platform === "win32"
    ? "still refuses every drive root"
    : "checked filesystem roots only";
  assert.deepEqual(report.notices.find(item => item.code === "home-not-resolved"), {
    code: "home-not-resolved", actionable: false,
    message: `Could not resolve the home folder (HOME=${missing}); the home-folder guard ${expectedPolicy}.`,
  });
  t.mock.method(fs, "readdirSync", () => { assert.fail("filesystem root was listed"); });
  assert.equal(auditProject({ path: path.parse(root).root }).findings[0]?.code, "project-root-refused");
});

test("R12 and R13 Windows protects the home drive, then every drive when home cannot be resolved", t => {
  const { resolveHome, refusesRoot } = require("../skills/audit-project-health/scripts/project-home");
  const driveHome = "D:\\Profiles\\demo";
  const roots = ["C:\\", "D:\\", "E:\\"];
  setHome(t, "D:\\missing", driveHome);
  t.mock.method(os, "platform", () => "win32");
  t.mock.method(os, "homedir", () => process.env.USERPROFILE);
  t.mock.method(os, "userInfo", () => ({ homedir: "D:\\missing" }));
  t.mock.method(fs.realpathSync, "native", file => file);
  const folders = [...roots, "D:\\Profiles", driveHome, path.win32.join(driveHome, "project")];
  t.mock.method(fs, "statSync", file => {
    const index = folders.indexOf(file);
    if (index < 0) throw new Error("Not in the fixture");
    return { dev: BigInt(file.charCodeAt(0)), ino: BigInt(index), isDirectory: () => true };
  });

  const resolved = resolveHome();
  assert.equal(resolved.notice, undefined);
  assert.deepEqual(roots.map(root => refusesRoot(root, resolved)), [false, true, false]);
  assert.ok(refusesRoot(driveHome, resolved));
  assert.equal(refusesRoot(path.win32.join(driveHome, "project"), resolved), false);

  process.env.USERPROFILE = "D:\\missing-user-profile";
  const unresolved = resolveHome();
  assert.deepEqual(roots.map(root => refusesRoot(root, unresolved)), [true, true, true]);
  assert.match(unresolved.notice.message, /HOME=D:\\missing/);
  assert.match(unresolved.notice.message, /refuses every drive root/i);
  assert.equal(unresolved.notice.actionable, false);
});

test("R14 terminal escapes include the complete Skills Checker list and extra controls", () => {
  const excerptPath = require.resolve("../skills/audit-agent-skills/scripts/skill-excerpt");
  const excerptSource = fs.readFileSync(excerptPath, "utf8");
  const [, characters, flags] = excerptSource.match(/sample\.replace\(\/(\[[^\]]+\])\/([a-z]+)/);
  const matches = new RegExp(characters, flags);
  let checked = 0;
  for (let first = 0; first <= 0x10ffff; first += 0x1000) {
    const block = Array.from({ length: 0x1000 }, (_, index) => String.fromCodePoint(first + index)).join("");
    for (const [character] of block.matchAll(matches)) {
      assert.notEqual(terminalText(character), character, `U+${character.codePointAt(0).toString(16)}`);
      checked++;
    }
  }
  assert.ok(checked > 0);
  for (const character of "\u00ad\u2061\u2062\u2063\u2064") assert.notEqual(terminalText(character), character);
  assert.equal(terminalText("普通 résumé 👋"), "普通 résumé 👋");
});

test("R14 terminal quotes only project values, caps lines, and preserves JSON evidence", t => {
  const root = project(t, {
    "package.json": '{"main":"missing.js","scripts":{"test":"node --test"}}',
    "main.js": `require('./a"b\u200b'); require('./${"x".repeat(500)}');`,
  });
  const report = auditProject({ path: root });
  const saved = JSON.stringify(report);
  const printed = humanReport(report);
  assert.ok(printed.includes('Relative import does not resolve: "./a\\"b\\u200b"'));
  assert.ok(printed.includes('declares a missing main entry: "missing.js"'));
  assert.ok(printed.includes('Confirm that "missing.js" is absent'));
  assert.equal(JSON.stringify(report), saved);
  assert.ok(report.findings.some(item => item.message.includes('./a"b\u200b')));

  const longValue = "x".repeat(500);
  const longLine = terminalText(longValue);
  assert.ok(Array.from(longLine).length <= 300);
  const [, retained, omitted] = longLine.match(/^(x+)… \(\+(\d+) characters; full text in --json\)$/u);
  assert.equal(retained.length + Number(omitted), longValue.length);
  const longReport = auditProject({ path: project(t, { "main.js": `require('./${longValue}');` }) });
  assert.match(humanReport(longReport), /… \(\+\d+ characters; full text in --json\)/u);
  assert.ok(longReport.findings.some(item => item.message.includes(longValue)));
});

test("R14 terminal quotes individual filenames in grouped and standalone notices", t => {
  const hiddenName = "first\u200b.bin";
  const standalone = project(t, { [hiddenName]: Buffer.from([0]) });
  const one = auditProject({ path: standalone });
  assert.match(humanReport(one), /Skipped "first\\u200b\.bin" because it looks binary/u);
  assert.ok(one.notices.some(notice => notice.message.includes(hiddenName)));

  const grouped = project(t, { [hiddenName]: Buffer.from([0]), "second.bin": Buffer.from([0]) });
  const two = auditProject({ path: grouped });
  assert.match(humanReport(two), /2 binary files skipped: "first\\u200b\.bin", "second\.bin"/u);
  assert.ok(two.notices.some(notice => notice.message.includes(`${hiddenName}, second.bin`)));
});

test("R15 README and skill identify who checks the scanner's own location", () => {
  for (const relative of ["../README.md", "../skills/audit-project-health/SKILL.md"]) {
    const document = fs.readFileSync(path.resolve(__dirname, relative), "utf8");
    assert.match(document, /script does not check (?:the location of its own file|where its own file is)/i);
    assert.match(document, /only the agent enforces/i);
  }
});
