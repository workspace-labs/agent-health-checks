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
