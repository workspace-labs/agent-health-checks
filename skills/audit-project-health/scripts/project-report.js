"use strict";

const { boundLabels } = require("./project-budget");

function escapeTerminalLine(text) {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufe00-\ufe0f\ufeff\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu, ch => {
    const code = ch.codePointAt(0);
    return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, "0")}`;
  });
}

const TERMINAL_LINE_LIMIT = 300;
const NOTICE_PATH_LIMIT = 10;

// Escape individual output lines before adding the renderer's own line breaks.
function terminalText(text) {
  const visible = escapeTerminalLine(text);
  if (visible.length <= 300) return visible;

  const prefix = [];
  let length = 0;
  for (const character of visible) {
    if (length < 300) prefix.push(character);
    length++;
  }
  if (length <= 300) return visible;

  let retained = 300;
  let suffix = `… (+${length - retained} characters; full text in --json)`;
  while (retained + suffix.length > 300) {
    retained = 300 - suffix.length;
    suffix = `… (+${length - retained} characters; full text in --json)`;
  }
  return prefix.slice(0, retained).join("") + suffix;
}

function quoteProjectValue(value) {
  return `"${String(value).replace(/["\\]/g, character => "\\" + character)}"`;
}

function filesystemErrorCode(error) {
  const code = error?.code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code) ? code : "UNKNOWN";
}

const terminalDetails = Symbol("terminal details");
const TEST_CODE_SUFFIX = " (in test code)";

function withTerminalText(item, details) {
  return Object.defineProperty(item, terminalDetails, { value: details });
}

function withProjectText(item, fields) {
  return withTerminalText({ ...item, ...fields(String) }, fields(quoteProjectValue));
}

function carryTerminalText(source, target) {
  return source[terminalDetails] ? withTerminalText(target, source[terminalDetails]) : target;
}

function withNoticePaths(notice, paths, heading, examples = paths.slice(0, NOTICE_PATH_LIMIT).map(quoteProjectValue)) {
  return withTerminalText({ ...notice, paths }, { ...notice[terminalDetails], pathList: { heading, examples } });
}

function hiddenInTerminal(notice) {
  return withTerminalText({ ...notice }, { ...notice[terminalDetails], hidden: true });
}

function markTestCode(finding) {
  const details = finding[terminalDetails];
  const result = { ...finding, message: finding.message + TEST_CODE_SUFFIX };
  return details ? withTerminalText(result, {
    ...details, message: (details.message ?? finding.message) + TEST_CODE_SUFFIX,
  }) : result;
}

const location = Symbol("notice path");
const label = Symbol("non-path notice label");
const groupedDescriptions = {
  "binary-source-skipped": "binary files skipped",
  "file-not-checked": "package entries that could not be checked",
  "intentional-large-asset": "intentional large assets retained",
  "oversized-text": "files skipped for size",
  "package-entry-not-built": "package entries awaiting build output",
  "project-artifact-excluded": "generated project items excluded",
  "symlink-escape": "links outside the project refused",
  "symlink-skipped": "links inside the project skipped",
  "symlink-unresolved": "unresolved links skipped",
  "unreadable-directory": "folders that could not be read",
  "unreadable-file": "files that could not be read",
  "workspace-artifact-excluded": "Workspace artifacts excluded",
};
const findingGroupHeadings = new Map([
  ["broken-relative-import", "Relative imports do not resolve"],
  ["missing-package-bin", "Package bin entries are missing"],
]);

// Keep the collector's public notice shape while carrying the exact path to the renderer.
function pathNotice(rel, notice) {
  if (typeof notice.message === "function") {
    const message = notice.message;
    notice = withProjectText(notice, format => ({ message: message(format(rel)) }));
  }
  return Object.defineProperty(notice, location, { value: rel });
}

function labeledNotice(notice, description) {
  return Object.defineProperty(notice, label, { value: description });
}

function groupPathNotices(notices) {
  const groups = new Map();
  for (const notice of notices) {
    if (notice[location] === undefined && !notice[label]) continue;
    if (!groups.has(notice.code)) groups.set(notice.code, []);
    groups.get(notice.code).push(notice);
  }
  const result = [];
  for (const notice of notices) {
    const group = groups.get(notice.code);
    if (!group || (notice[location] === undefined && !notice[label]) || group.length === 1) {
      result.push(notice);
      continue;
    }
    if (group[0] !== notice) continue;
    const examples = group.slice(0, NOTICE_PATH_LIMIT);
    const classification = notice.classification;
    const sameClass = group.every(item => item.classification === classification);
    const sample = group.length > examples.length ? " (first " + examples.length + ")" : "";
    const detail = (item, format) => {
      if (item[label]) return item[label](format);
      const renderedLocation = format(item[location]);
      return !sameClass && item.classification ? renderedLocation + " (" + item.classification + ")" : renderedLocation;
    };
    const heading = `${group.length} ${groupedDescriptions[notice.code] || "entries"}${sample}:`;
    const message = format => `${heading} ${examples.map(item => detail(item, format)).join(", ")}.`;
    const grouped = withProjectText({
      code: notice.code,
      count: group.length,
      ...(group.some(item => item.actionable !== undefined)
        ? { actionable: group.some(item => item.actionable !== false) } : {}),
      ...(sameClass && classification ? { classification } : {}),
    }, format => ({ message: message(format) }));
    const paths = group.flatMap(item => item[location] === undefined ? [] : [item[location]]);
    result.push(withNoticePaths(grouped, paths, heading, examples.map(item => detail(item, quoteProjectValue))));
  }
  return result;
}

function terminalPriority(finding) {
  if (finding.severity === "critical") return 0;
  if (finding.severity === "high") return 1;
  return finding.code === "source-not-read" ? 2 : 3;
}

function terminalField(item, field) {
  return item[terminalDetails]?.[field] ?? item[field];
}

function printNotice(lines, notice) {
  const details = notice[terminalDetails];
  if (details?.hidden) return;
  const prefix = `  [${notice.classification || notice.code}] `;
  const line = prefix + terminalField(notice, "message");
  const pathList = details?.pathList;
  if (pathList && escapeTerminalLine(line).length > TERMINAL_LINE_LIMIT) {
    lines.push(prefix + pathList.heading, ...pathList.examples.map(name => "    " + name));
  } else lines.push(line);
}

function printFindingLocations(lines, first, group) {
  if (group.length > 1) {
    for (const finding of group.slice(0, 5)) {
      const evidence = finding.code === "broken-relative-import" ? ` · ${terminalField(finding, "message")}` : "";
      lines.push(`    ${quoteProjectValue(finding.file)}:${finding.line}${evidence}`);
    }
    if (group.length > 5) lines.push(`    +${group.length - 5} more; full list in --json`);
  }
  if (first.locations) {
    const shown = first.locations.slice(0, 5);
    for (const { file, line, size } of shown) {
      const bytes = size === undefined ? "" : ` (${(size / (1024 * 1024)).toFixed(2)} MiB)`;
      lines.push(`    ${quoteProjectValue(file)}:${line}${bytes}`);
    }
    const remaining = first.locations.length - shown.length + (first.moreLocations || 0);
    if (remaining) lines.push(`    +${remaining} more; full list in --json`);
  }
}

function humanReport(report) {
  const stoppedBy = report.scan?.stoppedBy;
  const labels = stoppedBy?.length ? boundLabels(report.limits) : null;
  const lines = [
    `Project Checker — ${report.projectName}`,
    `${report.status} · ${report.stack.join(" / ")} · ${report.fileCount} files · ${report.durationMs}ms`,
    ...(labels ? [
      `Incomplete: stopped at ${stoppedBy.map(bound => labels[bound] ?? bound).join(" and ")}. The rest was not checked.`,
    ] : []),
    `Confirmed ${report.summary.confirmed} · Likely ${report.summary.likely} · Recommendations ${report.summary.recommendation}`,
    "",
  ];
  const groups = new Map();
  for (const item of report.findings) {
    const key = item.code + (item.message.endsWith(TEST_CODE_SUFFIX) ? TEST_CODE_SUFFIX : "");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const ordered = [...groups.values()].sort((a, b) => terminalPriority(a[0]) - terminalPriority(b[0]));
  let omitted = 0;
  for (const [index, group] of ordered.entries()) {
    const [first] = group;
    const count = group.length;
    if (index >= 8 && terminalPriority(first) > 2) {
      omitted += count;
      continue;
    }
    const message = terminalField(first, "message");
    const mixed = group.some(item => item.message !== first.message || terminalField(item, "message") !== message);
    const testCode = first.message.endsWith(TEST_CODE_SUFFIX) ? TEST_CODE_SUFFIX : "";
    const heading = mixed ? (findingGroupHeadings.get(first.code) ?? `Findings for ${first.code}`) + testCode : message;
    const repeat = count > 1 ? ` ×${count} different places` : "";
    lines.push(`[${first.severity.toUpperCase()} · ${first.confidence}] ${heading}${repeat}`);
    lines.push(`  ${quoteProjectValue(first.file)}:${first.line} · ${first.category} · ${first.code}`);
    printFindingLocations(lines, first, group);
    lines.push(`  Impact: ${terminalField(first, "impact")}`, `  Verify: ${terminalField(first, "verify")}`,
      `  Recommendation: ${terminalField(first, "recommendation")}`, "");
  }
  if (omitted) lines.push(`… ${omitted} ${omitted === 1 ? "finding" : "findings"} not shown; run with --json for every finding`, "");
  if (!report.findings.length) lines.push("No static findings in the bounded scan.", "");
  const visibleNotices = report.notices.filter(notice => !notice[terminalDetails]?.hidden);
  if (visibleNotices.length) {
    lines.push(`Scan boundaries (${visibleNotices.length})`);
    for (const notice of visibleNotices) printNotice(lines, notice);
    lines.push("");
  }
  lines.push(report.disclaimer);
  return lines.map(terminalText).join("\n");
}

module.exports = {
  pathNotice, labeledNotice, groupPathNotices, humanReport, terminalText, quoteProjectValue, withTerminalText,
  withProjectText, carryTerminalText, markTestCode, withNoticePaths, hiddenInTerminal, filesystemErrorCode,
};
