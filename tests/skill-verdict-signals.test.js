"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { auditSkillRoots } = require("../skills/audit-agent-skills/scripts/audit-skills");

const guide = "Use when preparing a searchable index of local documents.";
function scan(t, { script, ext, description = guide }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "verdict-signals-"));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const dir = path.join(root, "sample");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "SKILL.md"), "---\nname: sample\ndescription: " + description + "\n---\nPrepare the index.");
  if (script) fs.writeFileSync(path.join(dir, "check." + ext), script);
  return auditSkillRoots({ roots: [root] }).skills[0];
}

function commandCases(t, ext, code, positive, quiet) {
  for (const [cases, expected] of [[positive, true], [quiet, false]]) {
    for (const script of cases) {
      const skill = scan(t, { ext, script });
      const found = skill.findings.find(f => f.code === code);
      assert.equal(Boolean(found), expected, script);
      assert.equal(skill.status, expected ? "Needs review" : "Universal", script);
    }
  }
}

test("SK-B-01 identifies disk writes and forced git cleanup from literal operands", t => {
  commandCases(t, "sh", "destructive-command", [
    "dd of=output bs=1m < input", "dd bs=1m < input of=output", "dd<input of=output", "<input dd of=output", "dd if=input", "mkfs target", "mkfs.ext4 target",
    ...["eraseDisk", "eraseVolume", "zeroDisk", "randomDisk", "secureErase", "partitionDisk", "reformat"]
      .map(action => "diskutil " + action + " target"),
    ...["-f", "-fd", "-fdx", "-df", "--force"].map(flags => "git clean " + flags),
  ], ["dd --help", "dd < of=inputfilename", "mkfsinfo target", "diskutil list", "git clean -n", "git clean -- -f", "git clean -efoo", "git clean -de -f"]);
});

test("SK-B-01 follows command wrappers and their option operands", t => {
  commandCases(t, "sh", "destructive-command", [
    "xargs rm -rf", "xargs -0 -n 1 rm -rf", "xargs -I '{}' rm -rf '{}'", "xargs -p -t rm -rf",
    "xargs --max-args=1 -- rm -rf", "nohup rm -rf x", "time -p rm -rf x",
    "nice -n 5 rm -rf x", "timeout -k 2 5 rm -rf x", "xargs -0 timeout 5 nice -n 1 rm -rf",
  ], ["xargs echo", "xargs -I rm echo rm -rf", "nohup echo rm -rf", "time -o rm echo rm -rf",
    "nice -n 5 echo rm -rf", "timeout 5 echo rm -rf"]);
});

test("SK-A-01 limits fetch calls to bare and global receivers", t => {
  commandCases(t, "js", "network-access",
    ["await fetch(url)", "globalThis.fetch(url)", "window.fetch(url)", "self.fetch(url)"],
    ["const memo = { fetch() { return 42 } }; memo.fetch();", "class Store { fetch(key = makeKey()) { return key; } }",
      "function fetch(key) { return key; }", "this.fetch(url)", "obj.fetch(url)", "obj.window.fetch(url)",
      "const value = data . /* cache */ fetch(id)", "myfetch(url)", "$fetch(url)", "this.#fetch(url)", "éfetch(url)"]);
});

test("SK-A-01 resolves requests imports and named calls", t => {
  commandCases(t, "py", "network-access",
    ["import requests as r\nr.get(url)", "from requests import get\nget(url)",
      "from requests import (get as load, post)\nload(url)", "import os, requests\nrequests.get(url)"],
    [...["get", "post", "put", "patch", "delete", "head", "options", "request"].map(method => "requests." + method + "(url)"),
      "requests = {'title': 'Street map'}\nprint(requests.get('title'))",
      "def get(url):\n    return url\nget(url)", "from local import requests\nrequests.get(url)",
      "import requests as r\nrequests.get(url)", "from requests import get\ncache.get(url)",
      "# import requests\nrequests.get(url)", "hint = 'import requests'\nrequests.get(url)"]);
});

test("SK-A-05 recognizes English trigger forms and keeps wording alone advisory", t => {
  for (const term of ["requests", "requesting", "asked", "asking", "use when", "used when", "invoke", "invoked"]) {
    const description = "Builds an index of local documents. Example wording is " + term + ".";
    const skill = scan(t, { description });
    assert.equal(skill.status, "Universal", term);
    assert.ok(!skill.findings.some(f => f.code === "unclear-trigger"), term);
  }
  for (const [description, note] of [
    ["Builds an index for local documents if the reader requests a catalogue.", false],
    ["ينشئ فهرساً للمستندات المحلية إذا طلب القارئ قائمة بمحتوياتها.", true],
    ["Crée un index des documents locaux si le lecteur demande un catalogue.", true],
  ]) {
    const skill = scan(t, { description });
    assert.equal(skill.status, "Universal", description);
    assert.equal(skill.findings.find(f => f.code === "unclear-trigger")?.severity, note ? "info" : undefined);
  }
  const thin = scan(t, { description: "Makes things nice." });
  assert.equal(thin.status, "Needs review");
  assert.equal(thin.findings.find(f => f.code === "thin-description")?.severity, "review");
  assert.equal(thin.findings.find(f => f.code === "unclear-trigger")?.severity, "info");
});

test("F10 optional access on a global fetch receiver counts as a network call", t => {
  commandCases(t, "js", "network-access",
    ["globalThis?.fetch(url)", "window?.fetch(url)", "self ?. fetch(url)"],
    ["obj?.fetch(url)", "obj?.window?.fetch(url)", "this?.fetch(url)", "myglobalThis?.fetch(url)"]);
});

test("F11 an unaliased dotted requests import binds its top-level package", t => {
  commandCases(t, "py", "network-access",
    ["import requests.adapters\nrequests.get(url)", "import os, requests.packages.urllib3\nrequests.post(url)"],
    ["import requests.adapters as adapters\nrequests.get(url)", "import requests.adapters as r\nr.get(url)",
      "import requests_fake.adapters\nrequests.get(url)", "from requests import adapters\nrequests.get(url)"]);
});

test("F12 a standalone fetch before a new block is a call", t => {
  commandCases(t, "js", "network-access",
    ["fetch(url)\n{ }", "function run() {\n  fetch(makeUrl())\n  { let x = 1 }\n}",
      "fetch(url) /* comment */\n{ use(); }", "function run() { return\n{ fetch(url)\n{} } }"],
    ["function fetch(url) { return url; }", "function fetch(url)\n{ return url; }",
      "class Client { async fetch(url) { return url; } }", "class Client { fetch(url)\n{ return url; } }",
      "const client = { fetch(url)\n{ return url; } };", "client.fetch(url)\n{ }",
      "class Client extends choose({x: 1}) { fetch(url)\n{} }", "const client = cond ? 1 : { fetch(url)\n{} };"]);
});

test("F13 git clean dry-run overrides force in any option order", t => {
  commandCases(t, "sh", "destructive-command",
    ["git clean -fd", "git clean -fe -n", "git clean -f -- -n", "git clean -f -eignore-n"],
    ["git clean -nf", "git clean -fn", "git clean -f -n", "git clean -f --dry-run", "git clean --dry-run --force",
      "git clean -enf", "git clean --exclude -f", "git clean -n -f -- target"]);
});

test("F14 mkfs help and version invocations stay quiet", t => {
  commandCases(t, "sh", "destructive-command",
    ["mkfs target", "mkfs.ext4 target", "nice mkfs.ext4 target"],
    ["mkfs --help", "mkfs -V", "mkfs.ext4 --version", "nice mkfs.ext4 -V"]);
});

test("F15 command checks locate the Git subcommand and APFS volume action", t => {
  commandCases(t, "sh", "destructive-command",
    ["git -C repo clean -fdx", "git -c key=value clean -f", "git -C repo -c key=value clean -f",
      "git --git-dir data -C repo clean -df", "diskutil apfs eraseVolume target", "diskutil apfs deleteVolume target"],
    ["git -C clean status -f", "git -c key=clean status", "git -C repo clean -fn", "git --help clean -f", "git -Crepo clean -f",
      "diskutil apfs list", "diskutil apfs list eraseVolume", "diskutil info deleteVolume"]);
});

test("English trigger inflections invokes and invoking match whole words", t => {
  for (const [term, note] of [["invokes", false], ["invoking", false], ["reinvoking", true]]) {
    const skill = scan(t, { description: "Builds a searchable index of documents. Example wording is " + term + "." });
    assert.equal(skill.findings.some(f => f.code === "unclear-trigger"), note, term);
    assert.equal(skill.status, "Universal", term);
  }
  const doc = fs.readFileSync(path.join(__dirname, "../skills/audit-agent-skills/references/compatibility.md"), "utf8").replace(/\r\n/g, "\n");
  assert.match(doc, /^### Trigger wording\n\n[^\n]*invoking[^\n]*\n\n### Description listing budgets$/m);
});
