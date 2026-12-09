"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const repository = path.resolve(__dirname, "..");

function extractCodes(scripts) {
  // The emitters use literal code properties, conditional code properties, or
  // tuples for folder notices and Electron rules. Unavailable takes its code as
  // an argument. Labels, classification values and references to codes are data.
  const emissions = [
    /\bcode:\s*((?:"[a-z][a-z0-9-]*"|[\w.]+\s*\?)[^,\n}]*)(?=[,}\n])/g,
    /\[(?:excludedFolders|ignoredFolders),\s*("[a-z][a-z0-9-]*")\s*,/g,
    /\["(?:true|false)",\s*("[a-z][a-z0-9-]*")\s*,/g,
    /return unavailable\([^\n]+?,\s*("[a-z][a-z0-9-]*")\s*[,)]/g,
  ];
  const codes = new Set();
  for (const name of fs.readdirSync(scripts)) {
    if (!name.endsWith(".js")) continue;
    const source = fs.readFileSync(path.join(scripts, name), "utf8");
    for (const pattern of emissions) {
      for (const [, expression] of source.matchAll(pattern)) {
        for (const [, code] of expression.matchAll(/"([a-z][a-z0-9-]*)"/g)) codes.add(code);
      }
    }
  }
  return [...codes].sort();
}

test("OUT-9 documents every emitted Project Checker code exactly once", () => {
  const scripts = path.join(repository, "skills", "audit-project-health", "scripts");
  const document = fs.readFileSync(path.join(repository, "REPORT-FORMAT.md"), "utf8");
  const projectRules = document.split("### Project Checker codes")[1];
  assert.ok(projectRules, "expected the Project Checker code catalogue");
  const rows = [...projectRules.matchAll(/^\| `([a-z][a-z0-9-]*)` \|([^\r\n]*)$/gm)];
  const codes = rows.map(([, code, row]) => {
    assert.match(row, /^ [^|]+ \| [^|]+ \| [^|]+ \| [^|]+ \|$/, code);
    return code;
  });
  assert.equal(new Set(codes).size, codes.length, "duplicate Project Checker catalogue code");
  assert.deepEqual(codes.sort(), extractCodes(scripts));
});
