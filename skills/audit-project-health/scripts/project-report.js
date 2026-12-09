"use strict";

const { boundLabels } = require("./project-budget");

// Escape individual output lines before adding the renderer's own line breaks.
function terminalText(text) {
  const visible = text.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufe00-\ufe0f\ufeff\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu, ch => {
    const code = ch.codePointAt(0);
    return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, "0")}`;
  });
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

function markTestCode(finding) {
  const details = finding[terminalDetails];
  const result = { ...finding, message: finding.message + TEST_CODE_SUFFIX };
  return details ? withTerminalText(result, {
    ...details, message: (details.message ?? finding.message) + TEST_CODE_SUFFIX,
  }) : result;
}

const location = Symbol("notice path");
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

// Keep the collector's public notice shape while carrying the exact path to the renderer.
function pathNotice(rel, notice) {
  if (typeof notice.message === "function") {
    const message = notice.message;
    notice = withProjectText(notice, format => ({ message: message(format(rel)) }));
  }
  return Object.defineProperty(notice, location, { value: rel });
}

function groupPathNotices(notices) {
  const groups = new Map();
  for (const notice of notices) {
    if (notice[location] === undefined) continue;
    if (!groups.has(notice.code)) groups.set(notice.code, []);
    groups.get(notice.code).push(notice);
  }
  const result = [];
  for (const notice of notices) {
    const group = groups.get(notice.code);
    if (!group || notice[location] === undefined || group.length === 1) {
      result.push(notice);
      continue;
    }
    if (group[0] !== notice) continue;
    const examples = group.slice(0, 10);
    const classification = notice.classification;
    const sameClass = group.every(item => item.classification === classification);
    const sample = group.length > examples.length ? " (first " + examples.length + ")" : "";
    const detail = (item, renderedLocation) => !sameClass && item.classification
      ? renderedLocation + " (" + item.classification + ")" : renderedLocation;
    const message = paths => `${group.length} ${groupedDescriptions[notice.code] || "entries"}${sample}: ${paths.join(", ")}.`;
    result.push(withTerminalText({
      code: notice.code,
      message: message(examples.map(item => detail(item, item[location]))),
      count: group.length,
      ...(group.some(item => item.actionable !== undefined)
        ? { actionable: group.some(item => item.actionable !== false) } : {}),
      ...(sameClass && classification ? { classification } : {}),
    }, { message: message(examples.map(item => detail(item, quoteProjectValue(item[location])))) }));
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
    if (!groups.has(key)) groups.set(key, { first: item, count: 0 });
    groups.get(key).count++;
  }
  const ordered = [...groups.values()].sort((a, b) => terminalPriority(a.first) - terminalPriority(b.first));
  let omitted = 0;
  for (const [index, { first, count }] of ordered.entries()) {
    if (index >= 8 && terminalPriority(first) > 2) {
      omitted += count;
      continue;
    }
    const repeat = count > 1 ? ` ×${count}` : "";
    lines.push(`[${first.severity.toUpperCase()} · ${first.confidence}] ${terminalField(first, "message")}${repeat}`);
    lines.push(`  ${quoteProjectValue(first.file)}:${first.line} · ${first.category} · ${first.code}`);
    lines.push(`  Impact: ${terminalField(first, "impact")}`, `  Verify: ${terminalField(first, "verify")}`,
      `  Recommendation: ${terminalField(first, "recommendation")}`, "");
  }
  if (omitted) lines.push(`… ${omitted} ${omitted === 1 ? "finding" : "findings"} not shown`, "");
  if (!report.findings.length) lines.push("No static findings in the bounded scan.", "");
  if (report.notices.length) {
    lines.push(`Scan boundaries (${report.notices.length})`);
    for (const notice of report.notices) lines.push(`  [${notice.classification || notice.code}] ${terminalField(notice, "message")}`);
    lines.push("");
  }
  lines.push(report.disclaimer);
  return lines.map(terminalText).join("\n");
}

module.exports = {
  pathNotice, groupPathNotices, humanReport, terminalText, quoteProjectValue, withTerminalText, withProjectText, carryTerminalText, markTestCode,
};
