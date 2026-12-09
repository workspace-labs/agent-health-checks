#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { collectProject, compareNames, hash, isIntentionalReferenceData,
  SOURCE_EXT, isCodeSource, isRuntimeSource, isTestPath, isNonProductionSource } = require("./project-collection");
const { electronRules, executableEvidence, isExplicitNodeCli } = require("./source-evidence");
const { createPathProbe, resolveNodeEntry } = require("./project-paths");
const { relativeImportLiterals, maskJsxForCodeRules } = require("./import-context");
const { importProjectContext, createImportResolver, importDiskPath } = require("./import-resolution");
const { isBundledSource, bundledSourceNotices } = require("./bundled-source");
const { readGitTrackedPaths } = require("./git-index");
const { scanBudget } = require("./project-budget");
const { parsePackage } = require("./package-text");
const { jsonSyntaxLocation } = require("./json-syntax-location");
const { unexaminedLanguages, applicationTestSources, nestedElectronFolders, inElectronFolder } = require("./project-source-scope");
const { scriptCommands, scriptFileArgument, commandStart } = require("./package-commands");
const { pathNotice, groupPathNotices, humanReport, quoteProjectValue,
  withProjectText, withTerminalText, carryTerminalText, markTestCode, withNoticePaths,
  labeledNotice, filesystemErrorCode } = require("./project-report");
const { resolveHome, refusesRoot } = require("./project-home");
const { LOCKFILE_NAMES, findLockfileParent, pwaTools } = require("./project-package-artifacts");
const { declaredCliFiles, declaredAppFiles, commandOnlySources } = require("./project-commands");

const CHECKER_VERSION = "0.17.0";
const DEFAULT_LIMITS = Object.freeze({
  maxFiles: 2400,
  maxFileBytes: 512 * 1024,
  maxTotalBytes: 14 * 1024 * 1024,
  maxDurationMs: 1600,
});
const SOFTENED_TEST_RULES = new Set(["broken-relative-import", "debug-residue", "todo-concentration", "empty-catch"]);

function normalizeLimits(input = {}) {
  const out = {};
  for (const [key, fallback] of Object.entries(DEFAULT_LIMITS)) {
    const value = Number(input[key]);
    out[key] = Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  }
  return out;
}

function normalizeDeclaredPath(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  const normalized = path.posix.normalize(value.trim().replace(/\\/g, "/").replace(/^\.\//, ""));
  if (normalized === ".." || normalized.startsWith("../") || path.posix.isAbsolute(normalized)) return "";
  return normalized;
}

function exactPackagedFiles(pkg) {
  const values = pkg && pkg.build && Array.isArray(pkg.build.files) ? pkg.build.files : [];
  const exact = new Set();
  for (const value of values) {
    if (typeof value !== "string" || value.length > 256 || /[*?[\]{}!]/.test(value)) continue;
    const normalized = normalizeDeclaredPath(value);
    if (normalized) exact.add(normalized);
  }
  return exact;
}

function buildFilePatternMatches(pattern, rel) {
  if (typeof pattern !== "string" || pattern.length > 256) return null;
  const raw = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!raw || raw.startsWith("!") || /[\[\]{}()]/.test(raw)) return null;
  if ((raw.match(/\*\*|[*?]/g) || []).length > 16) return null;
  const normalized = path.posix.normalize(raw);
  if (normalized === ".." || normalized.startsWith("../") || path.posix.isAbsolute(normalized)) return null;
  if (!/[*?]/.test(normalized)) return normalized === rel;

  // Track every reachable path position once per token. A wildcard may extend
  // its current match, but never restarts a search over the previous tokens.
  let previous = new Uint8Array(rel.length + 1);
  previous[0] = 1;
  for (const token of normalized.matchAll(/\*\*\/|\*\*|[\s\S]/g)) {
    const [part] = token;
    const next = new Uint8Array(rel.length + 1);
    if (part === "**/") {
      next.set(previous); // A globstar followed by a slash may match nothing.
      let reachable = previous[0];
      for (let i = 0; i < rel.length; i++) {
        const char = rel[i];
        if (char === "/" && reachable) next[i + 1] = 1;
        reachable = previous[i + 1] || (reachable && !/[\r\n\u2028\u2029]/.test(char));
      }
    } else if (part === "*" || part === "**") {
      next[0] = previous[0];
      for (let i = 0; i < rel.length; i++) {
        const allowed = part === "*" ? rel[i] !== "/" : !/[\r\n\u2028\u2029]/.test(rel[i]);
        next[i + 1] = previous[i + 1] || (next[i] && allowed);
      }
    } else {
      for (let i = 0; i < rel.length; i++) {
        if (previous[i] && (part === "?" ? rel[i] !== "/" : part === rel[i])) next[i + 1] = 1;
      }
    }
    if (!next.includes(1)) return false;
    previous = next;
  }
  return previous[rel.length] === 1;
}

function excludedByExplicitBuildFiles(rel, pkg, timeExpired) {
  const values = pkg && pkg.build && Array.isArray(pkg.build.files) ? pkg.build.files : [];
  let hasPositivePattern = false;
  for (const value of values) {
    if (timeExpired() || typeof value !== "string") return false;
    const trimmed = value.trim();
    if (!trimmed || trimmed.startsWith("!")) continue;
    hasPositivePattern = true;
    const matches = buildFilePatternMatches(value, rel);
    if (matches === null || matches) return false;
  }
  return hasPositivePattern;
}

function declaredHumanDeliverables(pkg) {
  const config = pkg && pkg.projectDoctor;
  const values = config && Array.isArray(config.intentionalLargeAssets) ? config.intentionalLargeAssets : [];
  const exact = new Set();
  for (const value of values) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    if (value.kind !== "human-deliverable" || typeof value.path !== "string") continue;
    if (/[*?[\]{}!]/.test(value.path)) continue;
    const normalized = normalizeDeclaredPath(value.path);
    if (normalized && normalized !== ".") exact.add(normalized);
  }
  return exact;
}

function configuredBuildIcon(pkg, fileSet) {
  const build = pkg && pkg.build;
  if (!build || typeof build !== "object") return "";
  const declared = normalizeDeclaredPath((build.mac && build.mac.icon) || build.icon);
  if (!declared) return "";
  const candidates = path.posix.extname(declared) ? [declared] : [declared + ".icns", declared + ".ico", declared + ".png", declared];
  return candidates.find((candidate) => fileSet.has(candidate)) || "";
}

function assetReason(classification, prefix, value) {
  return { classification, reason: `${prefix} '${value}'`, terminalReason: `${prefix} ${quoteProjectValue(value)}` };
}

function classifyIntentionalLargeAsset(file, pkg, fileSet, timeExpired) {
  const rel = file.rel;
  // Collected entries are lstat-proven regular files inside the canonical project
  // root. The exact declaration and explicit package exclusion provide the two
  // additional pieces of evidence required for a non-runtime deliverable.
  if (declaredHumanDeliverables(pkg).has(rel) && excludedByExplicitBuildFiles(rel, pkg, timeExpired)) {
    return {
      classification: "declared-human-deliverable",
      reason: "declared as a human-facing deliverable and excluded by the explicit package build files",
    };
  }
  const icon = configuredBuildIcon(pkg, fileSet);
  if (icon && rel === icon) {
    return assetReason("declared-build-icon", "declared by package.json build icon", icon);
  }

  if (icon) {
    const parsedIcon = path.posix.parse(icon);
    const iconsetPrefix = path.posix.join(parsedIcon.dir, parsedIcon.name + ".iconset") + "/";
    if (rel.startsWith(iconsetPrefix)) {
      return assetReason("icon-generation-source", "belongs to the source iconset for declared build icon", icon);
    }
  }

  const parsedFile = path.posix.parse(rel);
  if (parsedFile.name.endsWith("-src")) {
    const stem = parsedFile.name.slice(0, -4);
    const packaged = exactPackagedFiles(pkg);
    for (const ext of [".png", ".jpg", ".jpeg", ".webp"]) {
      const sibling = path.posix.join(parsedFile.dir, stem + ext);
      if (fileSet.has(sibling) && packaged.has(sibling)) {
        return assetReason("packaged-source-master", "has packaged optimized sibling", sibling);
      }
    }
  }

  if (parsedFile.ext.toLowerCase() === ".zip") {
    const archiveDir = path.posix.dirname(rel);
    const dirName = path.posix.basename(archiveDir);
    if (dirName.endsWith("-zips")) {
      const sourceDir = path.posix.join(path.posix.dirname(archiveDir), dirName.slice(0, -5), parsedFile.name);
      const sourcePrefix = sourceDir + "/";
      if ([...fileSet].some((candidate) => candidate.startsWith(sourcePrefix))) {
        return assetReason("distribution-archive", "has unpacked source sibling", sourceDir);
      }
    }
  }

  return null;
}

function formatMiB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function lineAt(text, index) {
  return String(text || "").slice(0, Math.max(0, index)).split(/\r?\n/).length;
}

function makeFinding(reportDigest, data) {
  const finding = {
    code: String(data.code),
    category: String(data.category || "quality"),
    severity: String(data.severity || "low"),
    confidence: String(data.confidence || "recommendation"),
    message: String(data.message || "Review this evidence."),
    file: String(data.file || "."),
    line: Math.max(1, Number(data.line) || 1),
    impact: String(data.impact || "The project may be harder to verify or maintain."),
    verify: String(data.verify || "Inspect the cited evidence before changing code."),
    recommendation: String(data.recommendation || "Confirm the evidence and choose the smallest safe change."),
  };
  finding.id = hash(JSON.stringify({ reportDigest, ...finding })).slice(0, 24);
  if (data.locations) finding.locations = data.locations;
  if (data.moreLocations) finding.moreLocations = data.moreLocations;
  return carryTerminalText(data, finding);
}

const LOCATION_LIMIT = 50;

function countedEvidence({ evidence, locations, count }) {
  const more = count - locations.length;
  return { ...evidence, locations, ...(more ? { moreLocations: more } : {}) };
}

function coverageNotice(count, languages = [], testCount = 0, unjudgedTests = 0) {
  const tests = testCount ? ` (${testCount} in test code)` : "";
  const unjudged = unjudgedTests ? ` Discovered test files without a complete code check: ${unjudgedTests}.` : "";
  const message = `Code rules examined ${count} JavaScript/TypeScript file${count === 1 ? "" : "s"}${tests}. Other languages seen but not examined: ${languages.join(", ") || "none"}.${unjudged}`;
  return { code: "code-coverage", actionable: false, message };
}

function testScriptProblem(script, root, probe, missingOutputFolder, timeExpired) {
  const commands = scriptCommands(script, timeExpired);
  if (!commands?.length) return null;
  const placeholders = new Set(["echo", "exit", "true", ":"]);
  if (commands.every(words => placeholders.has(words[commandStart(words)]))) {
    return () => "The test script contains only placeholder commands (echo, exit, true or :).";
  }
  for (const words of commands) {
    if (timeExpired()) return null;
    if (placeholders.has(words[commandStart(words)])) continue;
    const argument = scriptFileArgument(words, true);
    if (!argument) continue;
    if (/[*?[\]{}!~]/.test(argument)) return null;
    const rel = normalizeDeclaredPath(argument);
    if (!rel || !(SOURCE_EXT.has(path.posix.extname(rel).toLowerCase()) ||
      /^(?:test|tests|spec)$/i.test(path.posix.basename(rel)))) return null;
    const absolute = path.resolve(root, rel);
    if (probe(absolute, "file") === false && probe(absolute, "directory") === false &&
      missingOutputFolder(absolute) === "" && !timeExpired()) {
      return format => `The test script names a missing file or folder: ${format(argument)}.`;
    }
    return null;
  }
  return null;
}

// A name can be present, absent, or uncheckable (permissions or a link boundary).
// A verified candidate wins even if another candidate could not be inspected.
function anyProjectFile(names, fileSet, root, probe) {
  let result = false;
  for (const name of names) {
    if (fileSet.has(name)) return true;
    const found = probe(path.resolve(root, name));
    if (found === true) return true;
    if (found === null) result = null;
  }
  return result;
}

function missingAfterCheck(found, subject, collected, incomplete = false, entry) {
  if (found === true) return false;
  if (found === false && !incomplete) return true;
  const unchecked = value => `${value} was not checked because the scan was incomplete or the path could not be verified.`;
  const fields = { code: "file-not-checked", actionable: false };
  const notice = typeof subject === "function"
    ? withProjectText(fields, format => ({ message: unchecked(subject(format)) }))
    : { ...fields, message: unchecked(subject) };
  collected.notices.push(entry === undefined ? notice : pathNotice(entry, notice));
  return false;
}

function absoluteSpelling(value) {
  return path.posix.isAbsolute(value) || path.win32.isAbsolute(value);
}

function missingPackageEntry(entry, field, root, probe, collected, missingOutputFolder, key) {
  if (absoluteSpelling(entry)) {
    // A command key is useful evidence only if it cannot itself spell a path.
    const safeKey = key && !absoluteSpelling(key.trim()) &&
      !/(?:^|\s)(?:[A-Za-z]:)?[\\/]|^file:/i.test(key) ? key : "";
    const description = format => `package.json ${field} entry${safeKey ? " " + format(safeKey) : ""} points to an absolute path that was not checked.`;
    const notice = withProjectText({ code: "file-not-checked", actionable: false },
      format => ({ message: description(format) }));
    collected.notices.push(labeledNotice(notice, description));
    return false;
  }
  const absolute = path.resolve(root, entry);
  const found = probe ? resolveNodeEntry(absolute, probe) : null;
  if (found === true) return false;
  const subject = format => `package.json ${field} entry ${format(entry)}`;
  const missingOutput = found === false ? missingOutputFolder(absolute) : "";
  if (missingOutput) {
    collected.notices.push(pathNotice(entry, {
      code: "package-entry-not-built", actionable: false,
      message: value => `package.json ${field} entry ${value}: not built yet, cannot confirm.`,
    }));
    return false;
  }
  return missingAfterCheck(missingOutput === null ? null : found, subject, collected, false, entry);
}

const javascriptExtensions = new Set([".js", ".jsx", ".mjs", ".cjs"]);
const typescriptExtensions = new Set([".ts", ".tsx", ".mts", ".cts"]);

function detectStack(files, pkg, otherLanguages) {
  const stack = new Set();
  const names = new Set(files.map((file) => file.rel.toLowerCase()));
  const extensions = new Set([...names].map(name => path.posix.extname(name)));
  const deps = { ...((pkg && pkg.dependencies) || {}), ...((pkg && pkg.devDependencies) || {}) };
  if ([...javascriptExtensions].some(extension => extensions.has(extension))) stack.add("JavaScript");
  if (names.has("tsconfig.json") || [...typescriptExtensions].some(extension => extensions.has(extension))) stack.add("TypeScript");
  if (deps.react) stack.add("React");
  if (deps.next || [...names].some((name) => /^next\.config\./.test(name))) stack.add("Next.js");
  if (deps.vite || [...names].some((name) => /^vite\.config\./.test(name))) stack.add("Vite");
  if (Object.keys(deps).some((name) => name.startsWith("@tanstack/"))) stack.add("TanStack");
  if (deps.electron || (pkg && typeof pkg.main === "string" && /electron/i.test(JSON.stringify(pkg.scripts || {})))) stack.add("Electron");
  if (deps["next-pwa"] || deps.workbox || deps["workbox-webpack-plugin"]) stack.add("PWA");
  for (const language of otherLanguages) stack.add(language);
  if (!stack.size) stack.add("Generic");
  return [...stack];
}

function importCheckOrder(files, pkg) {
  const folders = new Set(["src", "app", "lib"]);
  const bins = typeof pkg?.bin === "string" ? [pkg.bin] : Object.values(pkg?.bin || {});
  for (const entry of [pkg?.main, ...bins]) {
    const relative = normalizeDeclaredPath(entry);
    if (relative) folders.add(path.posix.dirname(relative));
  }
  const preferredFolders = [...folders];
  const first = [];
  const rest = [];
  for (const file of files) {
    const directory = path.posix.dirname(file.rel);
    const preferred = preferredFolders.some(folder =>
      directory === folder || directory.startsWith(folder + "/"));
    (preferred ? first : rest).push(file);
  }
  return first.concat(rest);
}

function reportVerdict(rawFindings, notices, reportDigest) {
  const evidence = rawFindings.slice();
  for (const notice of notices) {
    if (notice.actionable === false || notice.code === "oversized-text" || notice.code === "symlink-unresolved") continue;
    evidence.push(carryTerminalText(notice, {
      code: notice.code, category: "coverage", severity: notice.code === "symlink-escape" ? "medium" : "low", confidence: notice.code === "symlink-escape" ? "likely" : "recommendation",
      message: notice.message, file: ".", line: 1,
      impact: "The static report does not cover every item in the project tree.",
      verify: "Review the skipped or bounded area separately if it is relevant.",
      recommendation: "Keep scan exclusions intentional and use an approved focused check when stronger coverage is needed.",
    }));
  }

  const severityRank = { critical: 0, high: 1, medium: 2, low: 3 };
  const confidenceRank = { confirmed: 0, likely: 1, recommendation: 2 };
  const findings = evidence.map((item) => makeFinding(reportDigest, item)).sort((a, b) =>
    (severityRank[a.severity] ?? 9) - (severityRank[b.severity] ?? 9) ||
    (confidenceRank[a.confidence] ?? 9) - (confidenceRank[b.confidence] ?? 9) ||
    compareNames(a.file, b.file) || a.line - b.line || compareNames(a.code, b.code)
  );
  const count = (key, value) => findings.filter((finding) => finding[key] === value).length;
  const confirmed = count("confidence", "confirmed");
  const likely = count("confidence", "likely");
  const recommendation = count("confidence", "recommendation");
  const high = findings.filter((finding) => finding.severity === "critical" || finding.severity === "high").length;
  const status = confirmed || high ? "Needs attention" : findings.length ? "Watch" : "Healthy";
  const statusKey = status === "Needs attention" ? "attention" : status.toLowerCase();
  return { findings, status, statusKey, summary: { findings: findings.length, confirmed, likely, recommendation, high } };
}

function auditProject(options = {}) {
  const started = Date.now();
  const requested = path.resolve(String(options.projectPath || options.path || process.cwd()));
  const limits = normalizeLimits(options.limits);
  const budget = scanBudget(limits, started);
  const timeExpired = () => budget.expired();
  const projectId = String(options.projectId || path.basename(requested));
  const projectName = String(options.projectName || projectId);
  function unavailable(reason, code = "project-unavailable", terminalReason = reason) {
    const reportDigest = hash(`unavailable:${requested}:${reason}`);
    const message = detail => code === "project-root-refused" ? detail : `Project root is unavailable: ${detail}`;
    const finding = makeFinding(reportDigest, withTerminalText({
      code, category: "structure", severity: "high", confidence: "confirmed",
      message: message(reason), file: ".", line: 1,
      impact: "The checker cannot inspect or verify this folder.",
      verify: "Check that --path names an existing folder you can read.",
      recommendation: "Correct the project path or restore access, then scan again.",
    }, { message: message(terminalReason) }));
    return {
      schemaVersion: 1, checkerVersion: CHECKER_VERSION, readOnly: true, projectId, projectName, root: requested,
      digest: reportDigest, status: "Unavailable", statusKey: "unavailable", stack: ["Unknown"],
      summary: { findings: 1, confirmed: 1, likely: 0, recommendation: 0, high: 1 },
      findings: [finding], notices: [coverageNotice(0)], limits, fileCount: 0, totalBytes: 0, durationMs: budget.duration(),
      scan: { ...budget.scan(), complete: false },
      disclaimer: "Static evidence only. No project code was executed or changed.",
    };
  }

  if (options.profile !== undefined && options.profile !== "workspace") {
    const profile = String(options.profile);
    return /[\\/]/.test(profile) ? unavailable("Unknown profile")
      : unavailable("Unknown profile: " + profile, "project-unavailable", "Unknown profile: " + quoteProjectValue(profile));
  }
  const home = resolveHome(timeExpired);
  let root = requested;
  let rootEntries = [];
  try {
    if (!timeExpired()) {
      const stat = fs.statSync(requested);
      if (!stat.isDirectory()) return unavailable("Target is not a directory");
    }
    if (!timeExpired()) root = fs.realpathSync(requested);
    if (!timeExpired() && refusesRoot(root, home, timeExpired)) {
      return unavailable("This folder is too broad to audit. Name the project folder itself.", "project-root-refused");
    }
    if (!timeExpired()) rootEntries = fs.readdirSync(root, { withFileTypes: true });
  } catch (error) {
    return unavailable(`the requested folder could not be opened (${filesystemErrorCode(error)}).`);
  }

  const collected = collectProject(root, limits, rootEntries, started, options.profile, budget, true);
  if (home.notice) collected.notices.push(home.notice);
  // This notice is emitted from the final budget state after the rules pass.
  const collectionLimit = collected.notices.findIndex(item => item.code === "scan-limit");
  if (collectionLimit >= 0) collected.notices.splice(collectionLimit, 1);
  const probe = createPathProbe(root, requested, timeExpired);
  const fileMap = new Map(collected.files.map((file) => [file.rel, file]));
  const fileSet = new Set(fileMap.keys());
  const packageFile = fileMap.get("package.json");
  const parsed = parsePackage(packageFile);
  const digestInput = collected.files.map((file) => `${file.rel}\0${file.digest}`).join("\0");
  const reportDigest = hash(digestInput || `empty:${root}`);
  const rawFindings = [];
  const add = (data) => rawFindings.push(data);

  const unread = [...new Set([...collected.unreadSources, ...collected.failedSources])].sort();
  if (unread.length) {
    const remaining = unread.length > 5 ? ` and ${unread.length - 5} more` : "";
    add(withProjectText({
      code: "source-not-read", category: "coverage", severity: "medium", confidence: "recommendation",
      file: ".", line: 1,
      impact: "Source checks could miss problems in these files.",
      verify: "Review the listed files and the scan limits.",
      recommendation: "Raise the relevant limit or check a smaller project folder.",
    }, format => ({
      message: `${unread.length} JavaScript or TypeScript source file${unread.length === 1 ? " was" : "s were"} not read: ${unread.slice(0, 5).map(format).join(", ")}${remaining}`,
    })));
  }

  const manifestProblem = collected.packageReadError || packageFile?.packageProblem;
  if (manifestProblem) add({
    code: "unreadable-package-json", category: "structure", severity: "high", confidence: "confirmed",
    message: `Cannot read package.json as UTF-8 JSON because ${manifestProblem}.`, file: "package.json", line: 1,
    impact: "Package tooling cannot reliably read the project metadata.",
    verify: "Check read access, encoding and contents of package.json.",
    recommendation: "Make package.json readable as nonempty UTF-8 JSON and run the scan again.",
  });
  else if (parsed.problem) add({
    code: "package-not-examined", category: "coverage", severity: "low", confidence: "recommendation",
    message: `The root package.json was not examined because ${parsed.problem}.`, file: "package.json", line: 1,
    impact: "Package checks could not use the root metadata.", verify: "Check the structure of package.json.",
    recommendation: "Review the metadata and rerun the project check.",
  });
  else if (parsed.error) {
    const { line, column } = jsonSyntaxLocation(packageFile.text);
    add({
      code: "malformed-package-json", category: "structure", severity: "high", confidence: "confirmed",
      message: `package.json is not valid JSON (line ${line}, column ${column}).`,
      file: "package.json", line: 1,
      impact: "Package tooling cannot reliably read the project metadata.",
      verify: "Parse package.json with a JSON parser.", recommendation: "Correct only the malformed JSON, then re-run the scan and package checks.",
    });
  }

  const pkg = parsed.value;
  const importContext = importProjectContext({ pkg, fileMap, rootEntries, timeExpired });
  const { resolveRelativeImport, missingOutputFolder } = createImportResolver({
    root, probe, fileMap, importContext, timeExpired, isIgnored: collected.ignoreRules.matchesDirectory,
  });
  const languages = [...collected.otherLanguages].sort();
  const stack = detectStack(collected.files, pkg, languages);
  const readmeNames = rootEntries.filter(entry => /^readme(?:\.(?:md|markdown|txt|rst))?$/i.test(entry.name)).map(entry => entry.name);
  if (missingAfterCheck(timeExpired() ? null : anyProjectFile(readmeNames, fileSet, root, probe), "Root README.md", collected)) add({
    code: "missing-readme", category: "maintainability", severity: "low", confidence: "recommendation",
    message: "No root README.md was found.", file: ".", line: 1,
    impact: "Future contributors and agents must reverse-engineer how to run and verify the project.",
    verify: "Check whether operating instructions live in another intentional location.",
    recommendation: "Add a short README covering purpose, setup, run, test, and current behavior.",
  });

  if (pkg) {
    const main = typeof pkg.main === "string" ? pkg.main.replace(/^\.\//, "") : "";
    if (main && missingPackageEntry(main, "main", root, timeExpired() ? null : probe, collected, missingOutputFolder)) add(withProjectText({
      code: "missing-package-entry", category: "bug", severity: "high", confidence: "confirmed",
      file: "package.json", line: lineAt(packageFile.text, packageFile.text.indexOf('"main"')),
      impact: "Node or Electron cannot launch through the declared package entry.",
      recommendation: "Restore the entry file or correct the package main field.",
    }, format => ({
      message: `package.json declares a missing main entry: ${format(main)}`,
      verify: `Confirm that ${format(main)} is absent with the same filename and case.`,
    })));
    const bins = typeof pkg.bin === "string" ? [["", pkg.bin]]
      : pkg.bin && typeof pkg.bin === "object" && !Array.isArray(pkg.bin) ? Object.entries(pkg.bin) : [];
    const checkedBins = new Set();
    for (const [key, value] of bins) {
      if (typeof value !== "string") continue;
      const entry = value.replace(/^\.\//, "");
      if (!entry) continue;
      if (!absoluteSpelling(entry)) {
        if (checkedBins.has(entry)) continue;
        checkedBins.add(entry);
      }
      if (missingPackageEntry(entry, "bin", root, timeExpired() ? null : probe, collected, missingOutputFolder, key)) add(withProjectText({
        code: "missing-package-bin", category: "bug", severity: "high", confidence: "confirmed",
        file: "package.json", line: lineAt(packageFile.text, packageFile.text.indexOf('"bin"')),
        impact: "The declared command may fail to launch after installation.",
        recommendation: "Restore the command file or correct the package bin field.",
      }, format => ({
        message: `package.json declares a missing bin entry: ${format(entry)}`,
        verify: `Confirm that ${format(entry)} is absent with the same filename and case.`,
      })));
    }
    const scripts = pkg.scripts || {};
    const testScript = typeof scripts.test === "string" ? scripts.test.trim() : "";
    const testProblem = timeExpired() ? null : testScript
      ? testScriptProblem(testScript, root, probe, missingOutputFolder, timeExpired)
      : () => "The package has no usable test script.";
    if (testProblem) add(withProjectText({
      code: "missing-test-script", category: "tests", severity: "medium", confidence: "recommendation",
      file: "package.json", line: lineAt(packageFile.text, Math.max(0, packageFile.text.indexOf('"scripts"'))),
      impact: "Regressions are harder to detect consistently across agents and machines.",
      verify: "Check for a test runner invoked outside package.json before adding a script.",
      recommendation: "Expose the smallest reliable automated test command through the package scripts.",
    }, format => ({ message: testProblem(format) })));
    const dependencyCount = Object.keys(pkg.dependencies || {}).length + Object.keys(pkg.devDependencies || {}).length;
    if (dependencyCount && missingAfterCheck(timeExpired() ? null : anyProjectFile(LOCKFILE_NAMES, fileSet, root, probe), "Dependency lockfile", collected)) {
      const parent = findLockfileParent(root, home, timeExpired);
      const workspace = parent ? ` A lockfile exists in ${parent}; if this is a workspace package, that one applies.` : "";
      add({
        code: "missing-lockfile", category: "maintainability", severity: parent ? "low" : "medium",
        confidence: parent ? "recommendation" : "likely",
        message: "Dependencies are declared but no recognized lockfile was found." + workspace, file: "package.json", line: 1,
        impact: "Installs may resolve different dependency versions across machines or agents.",
        verify: "Confirm that the project intentionally excludes its package-manager lockfile.",
        recommendation: "Choose the project package manager and commit its lockfile when appropriate.",
      });
    }
  }

  const importLimit = 24;
  const checkedImports = new Map();
  const checkedRules = new Map();
  const edges = new Map();
  const bundledFiles = new Set();
  const rootSources = [];
  const srcSources = [];
  const remainingSources = [];
  const testSources = [];
  for (const file of collected.files) {
    if (file.binary || file.skipped || !isCodeSource(file.rel, options.profile)) continue;
    if (isTestPath(file.rel)) testSources.push(file);
    else if (!file.rel.includes("/")) rootSources.push(file);
    else if (file.rel.startsWith("src/")) srcSources.push(file);
    else remainingSources.push(file);
  }

  function checkImports(file) {
    const literals = [...relativeImportLiterals(file.text, file.rel, timeExpired)];
    const entries = [];
    if (timeExpired()) {
      missingAfterCheck(null, format => `Relative imports in ${format(file.rel)}`, collected);
      return { entries, complete: false };
    }
    const reportedThrough = new Map();
    const paths = new Map();
    const targets = new Map();
    let broken = 0;
    for (const { index, spec, spelling, optional, reanchored, referenceOnly } of literals) {
      if (timeExpired()) return { entries, complete: false };
      if (!paths.has(spec)) paths.set(spec, importDiskPath(file, spec));
      const base = paths.get(spec);
      if (index < (reportedThrough.get(base) ?? 0)) continue;
      let resolved = null;
      if (!reanchored) {
        if (!targets.has(base)) {
          let target;
          const result = resolveRelativeImport(file, base, rel => { target = rel; });
          targets.set(base, { result, target });
        }
        const { result, target } = targets.get(base);
        resolved = result;
        if (target && !referenceOnly && isCodeSource(target, options.profile) && fileMap.has(target)) {
          if (!edges.has(file.rel)) edges.set(file.rel, new Set());
          edges.get(file.rel).add(target);
        }
      }
      if (resolved === null) {
        if (timeExpired()) missingAfterCheck(null, format => `Relative import ${format(spelling)} in ${format(file.rel)}`, collected);
        entries.push({ notice: withProjectText({ code: "import-not-checked", actionable: false }, format => ({
          message: `Could not check relative import ${format(spelling)} in ${format(file.rel)}.`,
        })) });
      } else if (typeof resolved === "string") {
        entries.push({ output: resolved, index });
      } else if (resolved === false && optional) {
        entries.push({ notice: withProjectText({ code: "import-optional-absent", actionable: false }, format => ({
          message: `Optional import ${format(spelling)} in ${format(file.rel)} is absent (guarded load).`,
        })) });
      } else if (resolved === false) {
        // Keep the first omitted finding as evidence that the public cap was reached.
        if (broken++ === importLimit) {
          entries.push({ overflow: true });
          return { entries, complete: false };
        }
        const lineEnd = file.text.indexOf("\n", index);
        reportedThrough.set(base, lineEnd < 0 ? file.text.length : lineEnd);
        entries.push({ finding: withProjectText({
          code: "broken-relative-import", category: "bug", severity: "high", confidence: "confirmed",
          file: file.rel, line: lineAt(file.text, index),
          impact: "The importing module may fail to build or load.",
          verify: "Resolve the import with the project compiler and confirm filename case on disk.",
          recommendation: "Correct the import path or restore the missing module without changing unrelated imports.",
        }, format => ({ message: `Relative import does not resolve: ${format(spelling)}` })) });
      }
    }
    return { entries, complete: !timeExpired() };
  }

  let toolingLogs = 0;
  const electronDependency = pkg?.dependencies?.electron || pkg?.devDependencies?.electron;
  const isElectron = stack.includes("Electron");
  const electronFolders = nestedElectronFolders(collected.files, collected.notices, timeExpired);
  const commandEntries = timeExpired() ? new Set() : declaredCliFiles(pkg, normalizeDeclaredPath, timeExpired);

  function checkSourceRules(file) {
    if (timeExpired()) return null;
    const source = maskJsxForCodeRules(file.text, file.rel, timeExpired);
    if (source === null) return null;
    const evidence = executableEvidence(source, isElectron || inElectronFolder(file.rel, electronFolders), timeExpired, file.rel);
    if (!evidence || timeExpired()) return null;
    // Only prove that a tool is unpackaged while its declared file rules can be checked.
    const toolOutput = Boolean(electronDependency && file.rel.startsWith("scripts/") &&
      normalizeDeclaredPath(pkg.main) !== file.rel && excludedByExplicitBuildFiles(file.rel, pkg, timeExpired));
    if (timeExpired()) return null;
    if (evidence.mainGuard || isExplicitNodeCli(source)) commandEntries.add(file.rel);
    return { ...evidence, toolOutput, complete: true };
  }

  let anySourceJudged = false;
  for (const file of [...rootSources, ...srcSources, ...remainingSources, ...testSources]) {
    if (timeExpired()) break;
    const bundled = isBundledSource(file, timeExpired);
    if (bundled === null) break;
    if (bundled) {
      bundledFiles.add(file.rel);
      continue;
    }
    const imports = checkImports(file);
    checkedImports.set(file, imports);
    const source = checkSourceRules(file);
    if (source) checkedRules.set(file.rel, source);
    if (source?.complete && imports.complete) anySourceJudged = true;
  }
  collected.notices.push(...bundledSourceNotices([...bundledFiles].sort(compareNames)));
  const applicationTests = applicationTestSources(edges, timeExpired);
  const isTestCode = file => isTestPath(file) && !applicationTests.has(file);
  const appSources = [...checkedRules.keys()].filter(file => !isTestCode(file));
  const commandOnly = commandOnlySources({
    sources: checkedRules, edges, commandEntries, appSources, timeExpired,
    appEntries: declaredAppFiles(pkg, checkedRules, normalizeDeclaredPath, timeExpired),
  });
  function addCodeFinding(finding, testCode = isTestCode(finding.file)) {
    if (testCode) {
      finding = markTestCode(finding);
      if (SOFTENED_TEST_RULES.has(finding.code)) {
        finding.severity = "low";
        if (finding.confidence === "confirmed") finding.confidence = "likely";
      }
    }
    add(finding);
  }

  const sourceCounts = [new Map(), new Map()];
  const countedSources = [...checkedRules].sort(([a], [b]) => compareNames(a, b));
  for (const [rel, source] of countedSources) {
    const file = fileMap.get(rel);
    const totals = sourceCounts[Number(isTestCode(rel))];
    for (const [key, index] of source.settings) {
      const [, code, message, impact, recommendation] = electronRules.get(key);
      addCodeFinding({ code, category: "security", severity: "high", confidence: "likely", message, file: rel,
        line: lineAt(file.text, index), impact, verify: "Inspect the effective BrowserWindow webPreferences at runtime.", recommendation });
    }
    if (source.toolOutput) toolingLogs += source.logs.length;
    const logs = source.toolOutput || commandOnly.has(rel) ? [] : source.logs;
    const debugPlaces = [...source.debug.slice(0, LOCATION_LIMIT), ...logs.slice(0, LOCATION_LIMIT)].sort((a, b) => a - b);
    for (const [rule, count, offsets] of [
      ["todo", source.todo.length, source.todo],
      ["debug", source.debug.length + logs.length, debugPlaces],
      ["debugger", source.debug.length],
      ["log", logs.length],
      ["emptyCatch", source.emptyCatch.length, source.emptyCatch],
      ["dynamic", source.dynamic.length, source.dynamic],
    ]) {
      if (!count) continue;
      if (!totals.has(rule)) totals.set(rule, { count: 0, locations: [] });
      const total = totals.get(rule);
      total.count += count;
      if (!offsets) continue;
      for (const offset of offsets.slice(0, LOCATION_LIMIT - total.locations.length)) {
        total.locations.push({ file: rel, line: lineAt(file.text, offset) });
      }
      total.evidence ??= total.locations[0];
    }
  }

  const importsAwaitingOutput = new Map();
  const importExaminedSources = new Set();
  const examinedSources = new Set();
  let brokenImports = 0;
  const publicationOrder = [...checkedImports.keys()].sort((a, b) => compareNames(a.rel, b.rel));
  // Select capped findings in Round 1 order even though source is judged in read order.
  const preferredImports = importCheckOrder(publicationOrder, pkg);
  const appImports = preferredImports.filter(file => !isTestCode(file.rel));
  const testImports = preferredImports.filter(file => isTestCode(file.rel));
  publishImports: for (const file of [...appImports, ...testImports]) {
    const { entries, complete } = checkedImports.get(file);
    for (const { finding, notice, output, index, overflow } of entries) {
      if (overflow || (finding && brokenImports === importLimit)) {
        collected.notices.push({ code: "broken-import-limit", actionable: false, message: `Showing ${importLimit} broken relative imports. More exist.` });
        break publishImports;
      }
      if (finding) {
        brokenImports++;
        addCodeFinding(finding);
      } else if (notice) collected.notices.push(notice);
      else {
        const entry = importsAwaitingOutput.get(output);
        if (entry) entry.count++;
        else importsAwaitingOutput.set(output, { count: 1, file: file.rel, line: lineAt(file.text, index) });
      }
    }
    if (complete) {
      importExaminedSources.add(file.rel);
      if (checkedRules.get(file.rel)?.complete) examinedSources.add(file.rel);
    }
  }
  for (const [folder, { count, file, line }] of importsAwaitingOutput) {
    const imports = count === 1 ? "relative import points" : "relative imports point";
    collected.notices.push(withProjectText({
      code: "import-not-built", actionable: false,
    }, format => ({ message: `${count} ${imports} into ${format(folder + "/")}, which is not built or installed yet; cannot confirm. First: ${format(file)}:${line}.` })));
  }

  const pwa = pwaTools(pkg);
  if (pwa.present) {
    const nextManifests = ["app/manifest.ts", "app/manifest.js", "app/manifest.json"];
    const hasStaticManifest = [...fileSet].some(name => /(?:^|\/)(?:manifest\.json|(?:manifest|site)\.webmanifest)$/i.test(name));
    const hasNextManifest = stack.includes("Next.js") && !timeExpired() &&
      anyProjectFile(nextManifests, fileSet, root, probe);
    const workerNames = ["service-worker.js", "service-worker.ts", "sw.js", "sw.ts"];
    const conventionalWorkers = ["", "public", "src"].flatMap(dir => workerNames.map(name => path.posix.join(dir, name)));
    const hasWorker = timeExpired() ? null : anyProjectFile([...collected.workerPaths, ...conventionalWorkers], fileSet, root, probe);
    const incompleteWorkerSearch = collected.limited || collected.incompleteDirectories.size > 0 || timeExpired();
    function generated(subject, tool) {
      collected.notices.push({
        code: "pwa-generated-at-build",
        actionable: false,
        message: `${subject}: generated at build time by ${tool}; not checked`,
      });
    }
    if (!hasStaticManifest && !hasNextManifest && !incompleteWorkerSearch && !timeExpired()) {
      if (pwa.manifestGenerator) generated("Web app manifest", pwa.manifestGenerator);
      else if (hasNextManifest !== null) add({ code: "pwa-missing-manifest", category: "structure", severity: "medium", confidence: "likely", message: "PWA tooling is present but no web app manifest was found.", file: "package.json", line: 1, impact: "Install metadata and standalone behavior may be incomplete.", verify: "Inspect framework-generated metadata and the built output before treating this as a defect.", recommendation: "Add or explicitly generate a valid web app manifest." });
    }
    if (missingAfterCheck(hasWorker, "Source service worker", collected, incompleteWorkerSearch)) {
      if (pwa.workerGenerator) generated("Service worker", pwa.workerGenerator);
      else add({ code: "pwa-missing-worker", category: "performance", severity: "medium", confidence: "recommendation", message: "PWA tooling is present but no source service worker was found.", file: "package.json", line: 1, impact: "Offline and caching behavior may depend entirely on generated framework output.", verify: "Inspect the production build and registration path.", recommendation: "Document the generated worker or add an intentional offline strategy." });
    }
  }

  const protectedFiles = collected.files.filter(file => file.secret);
  const ignoredPaths = new Set(protectedFiles.filter(file =>
    collected.ignoreRules.ignoresFile(file.rel)).map(file => file.rel));
  const trackedPaths = ignoredPaths.size ? readGitTrackedPaths(root, timeExpired, [...ignoredPaths]) : null;
  const ignoredFiles = trackedPaths ? protectedFiles.filter(file =>
    ignoredPaths.has(file.rel) && !trackedPaths.has(file.rel)) : [];
  const quietPaths = new Set(ignoredFiles.map(file => file.rel));
  if (ignoredFiles.length) {
    const noun = ignoredFiles.length === 1 ? "file" : "files";
    const paths = [...quietPaths];
    const heading = `${ignoredFiles.length} protected ${noun} ignored by Git and not tracked; contents were not read:`;
    const more = paths.length > 10 ? `, and ${paths.length - 10} more` : "";
    const notice = withProjectText({
      code: "secret-file-ignored", actionable: false,
    }, format => ({
      message: `${heading} ${paths.slice(0, 10).map(format).join(", ")}${more}.`,
    }));
    collected.notices.push(withNoticePaths(notice, paths, heading));
  }
  const activeProtected = protectedFiles.filter(file => !quietPaths.has(file.rel));
  function reportProtectedFiles(secretFiles, testCode) {
    if (!secretFiles.length) return;
    const benignNames = secretFiles.every(file => [".npmrc", "debug.keystore"].includes(path.posix.basename(file.rel)));
    const hasNpmrc = secretFiles.some(file => path.posix.basename(file.rel).toLowerCase() === ".npmrc");
    addCodeFinding(withProjectText({
      code: "secret-files-present", category: "security", severity: benignNames ? "medium" : "high", confidence: "likely",
      message: `${secretFiles.length} secret-like file${secretFiles.length === 1 ? " is" : "s are"} present in the project tree; contents were not read.`, file: secretFiles[0].rel, line: 1,
      impact: "Secrets may be copied, committed, packaged, or exposed accidentally.",
      recommendation: "Keep secrets outside distributable source and document safe local configuration.",
    }, format => ({
      verify: "Confirm ignore rules and version-control status without printing secret values. " +
        "The checker protects a fixed list of file names. Other secret files, such as a randomly named cloud service-account key, " +
        "are read as ordinary text and are never reported as secret files." +
        (hasNpmrc ? " An .npmrc can hold a registry token." : "") +
        (secretFiles.length > 1 ? ` Files: ${secretFiles.map(file => format(file.rel)).join(", ")}.` : ""),
    })), testCode);
  }
  reportProtectedFiles(activeProtected.filter(file => !isTestCode(file.rel)), false);
  reportProtectedFiles(activeProtected.filter(file => isTestCode(file.rel)), true);

  const largeFiles = collected.files.filter((file) => file.size > 1024 * 1024 && !file.secret && !file.keyDocument).sort((a, b) => b.size - a.size || compareNames(a.rel, b.rel));
  const hasRootPackage = rootEntries.some(entry => entry.name === "package.json" && entry.isFile());
  const oversized = [];
  const intentionalLarge = [];
  const nonProductionLarge = [];
  for (const file of largeFiles) {
    if (timeExpired()) break;
    if (hasRootPackage && LOCKFILE_NAMES.includes(file.rel)) {
      collected.notices.push(withProjectText({ code: "large-root-lockfile", actionable: false, size: file.size }, format => ({
        message: `Root lockfile ${format(file.rel)} (${formatMiB(file.size)}) was excluded from the large-file finding.`,
      })));
      continue;
    }
    // Not runtime weight, for the same reason the tree is not runtime source. Disclosed as
    // one grouped non-actionable notice rather than a performance finding about the product.
    if (isNonProductionSource(file.rel, options.profile)) { nonProductionLarge.push(file); continue; }
    const classification = classifyIntentionalLargeAsset(file, pkg, fileSet, timeExpired);
    if (timeExpired()) break;
    if (classification) intentionalLarge.push({ file, ...classification });
    else oversized.push(file);
  }
  if (nonProductionLarge.length) collected.notices.push(withProjectText({
    code: "non-production-large-asset",
    message: "",
    actionable: false,
    classification: "non-production-tree",
  }, format => ({
    message: `Excluded ${nonProductionLarge.length} file${nonProductionLarge.length === 1 ? "" : "s"} over 1 MiB under non-production trees (scratch demos and skill templates); largest is ${format(nonProductionLarge[0].rel)} (${formatMiB(nonProductionLarge[0].size)}).`,
  })));
  for (const item of intentionalLarge.sort((a, b) => compareNames(a.file.rel, b.file.rel))) {
    const retained = (name, reason) => `Retained ${name} (${formatMiB(item.file.size)}): ${reason}.`;
    collected.notices.push(pathNotice(item.file.rel, withTerminalText({
      code: "intentional-large-asset",
      message: retained(item.file.rel, item.reason),
      actionable: false,
      classification: item.classification,
    }, { message: retained(quoteProjectValue(item.file.rel), item.terminalReason || item.reason) })));
  }
  if (oversized.length) {
    const largest = oversized[0];
    oversized.sort((a, b) => compareNames(a.rel, b.rel));
    const locations = oversized.slice(0, LOCATION_LIMIT).map(({ rel, size }) => ({ file: rel, line: 1, size }));
    const largeEvidence = countedEvidence({ evidence: { file: largest.rel, line: 1 }, locations, count: oversized.length });
    add(withProjectText({
      code: "large-project-files", category: "performance", severity: "low", confidence: "recommendation",
      ...largeEvidence,
      impact: "Large project files can slow packaging, loading, transfers, or repository operations.",
      verify: "Measure whether the cited file enters the shipped bundle or runtime path.",
      recommendation: "Compress, split, lazy-load, or exclude the file based on measured use.",
    }, format => ({
      message: `${oversized.length} file${oversized.length === 1 ? "" : "s"} over 1 MiB in the project folder; largest is ${format(largest.rel)} (${formatMiB(largest.size)}).`,
    })));
  }

  if (toolingLogs) collected.notices.push({
    code: "tooling-console-output", actionable: false, classification: "unpackaged-tool-output",
    message: `${toolingLogs} console.log occurrences belong to scripts excluded by the explicit Electron package files; executable debugger and other source checks still apply.`,
  });
  for (const [scope, totals] of sourceCounts.entries()) {
    const todo = totals.get("todo");
    const debug = totals.get("debug");
    const emptyCatch = totals.get("emptyCatch");
    const dynamic = totals.get("dynamic");
    const todoCount = todo?.count || 0;
    const debugCount = debug?.count || 0;
    const debuggerCount = totals.get("debugger")?.count || 0;
    const logCount = totals.get("log")?.count || 0;
    const emptyCatchCount = emptyCatch?.count || 0;
    const dynamicExecCount = dynamic?.count || 0;
    if (todoCount >= 8) addCodeFinding({ code: "todo-concentration", category: "maintainability", severity: "low", confidence: "recommendation", message: `${todoCount} TODO/FIXME markers remain in source files.`, ...countedEvidence(todo), impact: "Deferred work may hide known gaps or make readiness unclear.", verify: "Review the markers and distinguish active work from stale notes.", recommendation: "Convert meaningful items into tracked work and remove obsolete markers." });
    if (debuggerCount || logCount >= 4) addCodeFinding({ code: "debug-residue", category: "performance", severity: "low", confidence: "recommendation", message: `${debugCount} debugger or console.log statement${debugCount === 1 ? " remains" : "s remain"} in source files.`, ...countedEvidence(debug), impact: "Verbose production logging can expose data or add noise and small runtime cost.", verify: "Check the production build and intended logging policy.", recommendation: "Remove temporary statements or route intentional logs through the project logger." });
    if (emptyCatchCount) addCodeFinding({ code: "empty-catch", category: "bug", severity: "medium", confidence: "likely", message: `${emptyCatchCount} empty catch block${emptyCatchCount === 1 ? " suppresses" : "s suppress"} errors without evidence.`, ...countedEvidence(emptyCatch), impact: "Failures may become silent and difficult to diagnose.", verify: "Exercise the surrounding failure path and inspect expected recovery behavior.", recommendation: "Handle, report, or deliberately document the swallowed error." });
    if (dynamicExecCount) addCodeFinding({ code: "dynamic-code-execution", category: "security", severity: "high", confidence: "likely", message: `${dynamicExecCount} dynamic code execution primitive${dynamicExecCount === 1 ? " was" : "s were"} found.`, ...countedEvidence(dynamic), impact: "Untrusted input may become executable code if the call path is not tightly controlled.", verify: "Trace every input reaching the cited primitive.", recommendation: "Replace dynamic evaluation with explicit parsing or a constrained dispatch table." });
    const below = [];
    if (!debuggerCount && logCount > 0 && logCount < 4) below.push(`${logCount} console.log`);
    if (todoCount > 0 && todoCount < 8) below.push(`${todoCount} TODO`);
    if (below.length) {
      const notice = { code: "below-threshold", actionable: false,
        message: `Seen below the finding thresholds: ${below.join(", ")}.` };
      collected.notices.push(scope ? markTestCode(notice) : notice);
    }
  }

  const seenTestCode = [...examinedSources].filter(isTestCode).length;
  const unjudgedTestCode = [...collected.testSourcePaths]
    .filter(rel => !examinedSources.has(rel) && !bundledFiles.has(rel));
  collected.notices.push(coverageNotice(examinedSources.size, languages, seenTestCode, unjudgedTestCode.length));
  const programmingLanguages = unexaminedLanguages(collected.files, options.profile, timeExpired);
  if (programmingLanguages.length) add({
    code: "code-not-examined", category: "coverage", severity: "low", confidence: "recommendation",
    message: `${programmingLanguages.join(", ")} code was not examined.`, file: ".", line: 1,
    impact: "Source issues in these languages can be absent from this report.",
    verify: "Review which languages have source files in this project.",
    recommendation: "Use a checker that examines those languages.",
  });

  const unjudged = new Set([...unread, ...unjudgedTestCode]);
  for (const file of collected.files) {
    if (!file.binary && isRuntimeSource(file.rel, options.profile) &&
        !examinedSources.has(file.rel) && !bundledFiles.has(file.rel)) unjudged.add(file.rel);
  }
  const unjudgedSources = [...unjudged].sort();
  timeExpired();
  function verdictWithLimits() {
    const limitNotice = budget.notice();
    return reportVerdict(rawFindings, limitNotice ? [...collected.notices, limitNotice] : collected.notices, reportDigest);
  }
  const beforeReport = budget.notice()?.message;
  let verdict = verdictWithLimits();
  // Preparing the report can reach a time bound after the checks finished.
  timeExpired();
  const limitNotice = budget.notice();
  if (beforeReport !== limitNotice?.message) verdict = verdictWithLimits();
  if (limitNotice) collected.notices.push(limitNotice);
  const scan = budget.scan(unjudgedSources);
  const judgedFile = examinedSources.size || importExaminedSources.size || packageFile ||
    rawFindings.some(f => f.code !== "source-not-read" && f.code !== "code-not-examined" && f.code !== "missing-readme") ||
    collected.files.some(file => !file.skipped && !file.binary && !isRuntimeSource(file.rel, options.profile));
  const runtimeJudgmentRequired = collected.listingCutShort || anySourceJudged || unjudgedSources.length > 0;
  const nothingJudged = runtimeJudgmentRequired ? !anySourceJudged : !judgedFile;
  const timeStopped = scan.stoppedBy.some(bound => bound === "time" || bound === "wall");
  const stoppedBeforeJudgment = timeStopped && nothingJudged && verdict.statusKey !== "attention";
  if (stoppedBeforeJudgment) collected.notices.push({
    code: "project-unavailable", actionable: false,
    message: "Stopped before any file was judged. Run again on a quieter machine or with a higher --max-duration-ms.",
  });
  return {
    schemaVersion: 1, checkerVersion: CHECKER_VERSION, readOnly: true, projectId, projectName, root, digest: reportDigest,
    status: stoppedBeforeJudgment ? "Unavailable" : verdict.status,
    statusKey: stoppedBeforeJudgment ? "unavailable" : verdict.statusKey, stack, summary: verdict.summary, scan,
    findings: verdict.findings, notices: groupPathNotices(collected.notices), limits, fileCount: collected.files.length + collected.linkCount,
    totalBytes: collected.totalBytes, durationMs: budget.duration(),
    disclaimer: "Static evidence only. No project code was executed, fetched, installed, or changed.",
  };
}

function resolveFinding(report, request = {}) {
  if (!report || report.digest !== String(request.digest || "")) return null;
  const finding = (report.findings || []).find((item) => item.id === String(request.findingId || ""));
  return finding ? { report, finding } : null;
}

if (require.main === module) {
  const { run } = require("./project-cli");
  process.exitCode = run(process.argv.slice(2), auditProject, CHECKER_VERSION);
}

module.exports = { DEFAULT_LIMITS, auditProject, collectProject, humanReport, isIntentionalReferenceData, resolveFinding };
