"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { pathNotice, withProjectText, withTerminalText, quoteProjectValue,
  withNoticePaths, filesystemErrorCode } = require("./project-report");
const { projectContext } = require("./project-context");
const { createIgnoreRules } = require("./project-ignore");
const { scanBudget } = require("./project-budget");
const { hasUtf16Mark, packageReadProblem } = require("./package-text");

const WORKSPACE_ARTIFACT_DIRS = new Map([
  [".backup-install", "workspace-install-backup"],
  [".backup-pipeline", "workspace-task-backup"],
  [".proof", "workspace-review-proof"],
  [".proof-pipeline", "workspace-review-proof"],
  [".trash", "workspace-recoverable-trash"],
]);
// Editor/tool backup FILES the project keeps beside its source (the .gitignore shapes
// "*.bak" and "*.bak-*"). Disclosed like the artifact folders above and never scanned as
// shipped source, so a retained backup cannot raise coverage or source findings of its own.
const WORKSPACE_ARTIFACT_FILE = /\.bak(?:$|-)/;
const SKIP_DIRS = new Set([
  ".git", ".next", ".nuxt", ".svelte-kit", ".turbo", ".cache", ".parcel-cache",
  ".venv", "__pycache__", "node_modules", "DerivedData", ".idea", ".vscode",
  ".gradle", ".expo", ".angular", ".output", ".yarn", ".vite", "Pods", ".dart_tool",
]);
const ROOT_OUTPUT_DIRS = new Set(["vendor", "dist", "build", "out", "tmp", "coverage", "target"]);
const OUTPUT_MARKERS = new Set(["package.json", "build.gradle", "build.gradle.kts"]);
const SECRET_NAMES = /^(?:\.env(?:\..+)?|.*\.(?:pem|key|p12|pfx|keystore|jks)|id_(?:rsa|ed25519|ecdsa|dsa)|\.(?:npmrc|netrc|pypirc|git-credentials)|credentials\.json)$/i;
const TEMPLATE_SUFFIX = /\.(?:example|sample|template|dist)$/i;
const DESKTOP_METADATA = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);
const BINARY_EXT = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".icns", ".pdf", ".zip",
  ".gz", ".7z", ".tar", ".apk", ".aab", ".woff", ".woff2", ".ttf", ".otf", ".mp3", ".mp4", ".mov",
  ".wav", ".ogg", ".flac", ".m4a", ".aac", ".bmp", ".tif", ".tiff", ".heic", ".psd",
  ".eot", ".jar", ".class", ".dex", ".avi", ".dmg", ".app", ".exe", ".dll", ".so", ".dylib", ".wasm", ".sqlite",
]);
const SOURCE_EXT = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".mts", ".cts"]);
const BINARY_SOURCE_EXT = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"]);
const TS_PACKET_BYTES = 188;
// Recognize other source languages by filename without claiming to analyze them.
const OTHER_LANGUAGES = new Map(Object.entries({
  ".py": "Python", ".pyi": "Python", ".go": "Go", ".rs": "Rust", ".swift": "Swift", ".php": "PHP",
  ".java": "Java", ".kt": "Kotlin", ".kts": "Kotlin", ".cs": "C#", ".c": "C", ".h": "C/C++",
  ".cc": "C++", ".cpp": "C++", ".cxx": "C++", ".hpp": "C++", ".m": "Objective-C/MATLAB", ".mm": "Objective-C++",
  ".dart": "Dart", ".rb": "Ruby", ".pl": "Perl", ".pm": "Perl", ".lua": "Lua", ".r": "R",
  ".scala": "Scala", ".groovy": "Groovy", ".ex": "Elixir", ".exs": "Elixir", ".erl": "Erlang",
  ".hs": "Haskell", ".clj": "Clojure", ".fs": "F#", ".fsx": "F#", ".jl": "Julia", ".zig": "Zig",
  ".sh": "Shell", ".bash": "Shell", ".zsh": "Shell", ".fish": "Shell", ".ps1": "PowerShell",
  ".html": "HTML", ".htm": "HTML", ".css": "CSS", ".scss": "Sass", ".sass": "Sass", ".less": "Less",
  ".vue": "Vue", ".svelte": "Svelte", ".astro": "Astro", ".sql": "SQL",
}));
const REFERENCE_DATA_EXT = new Set([".csv", ".tsv", ".jsonl", ".ndjson"]);

function displayPath(root, absolute) {
  const rel = path.relative(root, absolute).split(path.sep).join("/");
  return rel || ".";
}

function compareNames(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function isProtectedFile(name, rel) {
  const environmentFile = /\.env$/i.test(name) && !/^(?:example|sample|template)\./i.test(name);
  return !TEMPLATE_SUFFIX.test(name) && (environmentFile || SECRET_NAMES.test(name) || /(?:^|\/)\.aws\/credentials$/i.test(rel));
}

function hasZipSignature(absolute, listed, timeExpired) {
  if (listed.size < 4 || timeExpired()) return false;
  let fd;
  try {
    if (fs.realpathSync(absolute) !== absolute || timeExpired()) return false;
    fd = fs.openSync(absolute, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    if (timeExpired()) return false;
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.dev !== listed.dev || opened.ino !== listed.ino || timeExpired()) return false;
    const header = Buffer.alloc(4);
    return fs.readSync(fd, header, 0, 4, 0) === 4 && header.readUInt32BE(0) === 0x504b0304;
  } catch {
    return false; // An unverified .key keeps its protected classification.
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function inside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel));
}

function isIntentionalReferenceData(rel) {
  const normalized = String(rel || "").split(path.sep).join("/").toLowerCase();
  const segments = normalized.split("/");
  return REFERENCE_DATA_EXT.has(path.posix.extname(normalized)) &&
    segments.some((segment) => segment === "data" || segment === "reference" || segment === "references");
}

function hash(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function isTransportStream(sample, size) {
  if (sample.length < 2 * TS_PACKET_BYTES || size % TS_PACKET_BYTES !== 0) return false;
  for (let offset = 0; offset < sample.length; offset += TS_PACKET_BYTES) {
    if (sample[offset] !== 0x47) return false;
  }
  return true;
}

function isTestPath(rel) {
  return /(?:^|\/)(?:tests?|__tests__|fixtures?)(?:\/|$)|\.(?:test|spec)\.[^.]+$/i.test(String(rel || ""));
}

// Trees a project keeps beside its source that are not the shipped product: scratch
// mockups and their drivers ("demos/..."), and a skill's starter code ("skills-library/
// <skill>/templates/..."). Top-level output folders are excluded during traversal. Narrow on purpose: the segment must be exactly "demos", so a root
// "demo-debug.js" is still ordinary source, and the template rule is anchored to a skill
// package, so an application's own "src/templates/app.js" still counts.
function isNonProductionSource(rel, profile) {
  if (profile !== "workspace") return false;
  const value = String(rel || "");
  return /(?:^|\/)demos(?:\/|$)/.test(value)
    || /^skills-library\/[^/]+\/templates(?:\/|$)/.test(value);
}

function isCodeSource(rel, profile) {
  return SOURCE_EXT.has(path.posix.extname(rel).toLowerCase()) && !isNonProductionSource(rel, profile);
}

function isRuntimeSource(rel, profile) {
  return isCodeSource(rel, profile) && !isTestPath(rel);
}

function shouldSkipFolder(name, profile) {
  return SKIP_DIRS.has(name) || (profile === "workspace" && (name === ".pipeline" || WORKSPACE_ARTIFACT_DIRS.has(name)));
}

function collectProject(root, limits, rootEntries, started, profile, budget = scanBudget(limits, started), reserveForRules = false) {
  const files = [];
  const pending = [];
  const unread = new Set();
  const testSourcePaths = new Set();
  const failedSources = new Set();
  let inspectedLinks = 0;
  let linkCount = 0;
  const notices = [];
  let context;
  const incompleteDirectories = new Set();
  const unreadableEntries = [];
  const unreadableErrors = new Map();
  let unreadableCount = 0;
  const workerPaths = [];
  const nestedPackages = [];
  const otherLanguages = new Set();
  const excludedFolders = new Set();
  const ignoredFolders = new Set();
  let packageReadError = "";
  let totalBytes = 0;
  let listing = true;
  let listingCutShort = false;

  function timeExpired() {
    const expired = budget.expired(listing ? 0.5 : 1);
    if (expired && listing) listingCutShort = true;
    return expired;
  }

  function reportLink(rel, absolute, counted) {
    if (counted) linkCount++;
    if (inspectedLinks >= limits.maxFiles || timeExpired()) return;
    inspectedLinks++;
    let real = "";
    let resolutionCode = "";
    try { real = fs.realpathSync(absolute); }
    catch (error) { resolutionCode = error && error.code ? error.code : "unresolved"; }
    const escaped = real && !inside(root, real);
    // Keep a bounded safety check on known links even when higher priority source
    // took the file slots. Only admitted links contribute to the collected count.
    if (!counted && !escaped) return;
    notices.push(pathNotice(rel, {
      code: resolutionCode ? "symlink-unresolved" : escaped ? "symlink-escape" : "symlink-skipped",
      ...(real && !escaped ? { actionable: false, classification: "in-project-symlink" } : {}),
      message: name => resolutionCode
        ? `Skipped unresolved symlink (${resolutionCode}): ${name}`
        : escaped ? `Refused symlink escaping the project: ${name}` : `Skipped symlink: ${name}`,
    }));
  }

  const ignoreRules = createIgnoreRules(root, limits, timeExpired);

  function artifactContext() {
    if (!context) {
      const canRead = rel => !timeExpired() && (!rel.includes("/") ||
        !ignoreRules.ignoresDirectory(rel.slice(0, rel.lastIndexOf("/"))));
      context = projectContext(root, limits, notices, canRead, profile);
    }
    return context;
  }

  function isAppBundle(absolute) {
    try {
      const contents = path.join(absolute, "Contents");
      return !timeExpired() && fs.lstatSync(contents).isDirectory() && !timeExpired() &&
        fs.lstatSync(path.join(contents, "Info.plist")).isFile();
    } catch { return false; }
  }

  function recordUnreadableEntry(rel, error) {
    const code = filesystemErrorCode(error);
    unreadableCount++;
    unreadableErrors.set(code, (unreadableErrors.get(code) || 0) + 1);
    unreadableEntries.push({ rel, code });
  }

  function walk(dir) {
    // A caller may already have listed the root when the deadline expires.
    // Retain names already in memory without starting another directory read.
    if (!(dir === root && rootEntries) && timeExpired()) return;
    let entries;
    try {
      entries = dir === root && rootEntries ? rootEntries : fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (error?.code === "ENOENT") return;
      const rel = displayPath(root, dir);
      incompleteDirectories.add(rel);
      if (error?.code) {
        recordUnreadableEntry(rel, error);
      } else {
        notices.push(pathNotice(rel, {
          code: "unreadable-directory", message: name => `Could not read ${name} (${filesystemErrorCode(error)}).`,
        }));
      }
      return;
    }
    const rootLevel = dir === root;
    const parentRel = rootLevel ? "" : displayPath(root, dir) + "/";
    const outputParent = rootLevel || entries.some(entry => OUTPUT_MARKERS.has(entry.name) && entry.isFile());
    const directories = [];
    // Keep candidates returned by this listing even if it used up the listing
    // allowance. Collecting those names starts no further disk operation.
    for (const entry of entries) {
      const rel = parentRel + entry.name;
      if (entry.isDirectory()) {
        directories.push(entry.name);
        if (shouldSkipFolder(entry.name, profile) || (outputParent && ROOT_OUTPUT_DIRS.has(entry.name)) ||
            (isNonProductionSource(rel, profile) && !isNonProductionSource(parentRel, profile))) excludedFolders.add(rel);
        continue;
      }
      if (DESKTOP_METADATA.has(entry.name)) continue;
      if (!rootLevel && entry.name === "package.json") nestedPackages.push(rel);
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      const protectedFile = entry.isFile() && isProtectedFile(entry.name, rel);
      if (profile === "workspace" && entry.isFile() && !protectedFile && WORKSPACE_ARTIFACT_FILE.test(entry.name)) {
        notices.push(pathNotice(rel, {
          code: "workspace-artifact-excluded",
          message: name => `Excluded Workspace artifact file ${name}; it was not scanned as shipped project source.`,
          actionable: false,
          classification: "workspace-editor-backup",
        }));
        continue;
      }
      if (entry.isFile() && !protectedFile && isCodeSource(rel, profile)) {
        (isTestPath(rel) ? testSourcePaths : unread).add(rel);
      }
      if (/(?:service-worker|sw)\.(?:js|ts)$/i.test(entry.name)) workerPaths.push(rel);
      pending.push({ rel, absolute: path.join(dir, entry.name), ext, protectedFile, link: entry.isSymbolicLink() });
    }
    if (timeExpired()) return;
    ignoreRules.readDirectory(dir, entries);
    if (rootLevel) artifactContext();
    // Discover source in root src before large non-source trees.
    directories.sort((a, b) => {
      if (rootLevel && (a === "src" || b === "src") && a !== b) return a === "src" ? -1 : 1;
      return compareNames(a, b);
    });

    for (const name of directories) {
      if (timeExpired()) return;
      const absolute = path.join(dir, name);
      const rel = parentRel + name;
      let stat;
      try { stat = fs.lstatSync(absolute); } catch (error) {
        if (error?.code !== "ENOENT") {
          incompleteDirectories.add(displayPath(root, dir));
          recordUnreadableEntry(rel, error);
        }
        continue;
      }
      if (timeExpired()) return;
      if (stat.isDirectory()) {
        const ignored = ignoreRules.matchesDirectory(rel);
        if (ignored) ignoredFolders.add(rel);
        const skipByName = shouldSkipFolder(name, profile) || (outputParent && ROOT_OUTPUT_DIRS.has(name));
        if (!ignored && !skipByName && name.endsWith(".app") && isAppBundle(absolute)) {
          excludedFolders.add(rel);
          continue;
        }
        const excluded = ignored ? null : artifactContext().excludedDirectory(rel);
        if (excluded) {
          notices.push(pathNotice(rel, { code: "project-artifact-excluded", message: name => `Excluded ${name}: ${excluded.reason}.`, actionable: false, classification: excluded.classification }));
          continue;
        }
        const artifactClassification = profile === "workspace" && WORKSPACE_ARTIFACT_DIRS.get(name);
        if (artifactClassification) {
          notices.push(pathNotice(rel, {
            code: "workspace-artifact-excluded",
            message: name => `Excluded Workspace artifact folder ${name}; its contents were not scanned as shipped project source.`,
            actionable: false,
            classification: artifactClassification,
          }));
          continue;
        }
        if (!skipByName && !ignored) walk(absolute);
        continue;
      }
      // A directory changed after listing. Do not traverse a replacement.
      incompleteDirectories.add(displayPath(root, dir));
    }
  }

  function priority(file) {
    if (file.rel === "package.json") return 0;
    if (unread.has(file.rel)) {
      if (!file.rel.includes("/")) return 1;
      return file.rel.startsWith("src/") ? 2 : 3;
    }
    if (!isTestPath(file.rel) && /(?:^|\/)(?:package\.json|manifest\.json|[^/]+\.webmanifest|[^/]+\.lock|[^/]*lock\.(?:json|yaml))$/i.test(file.rel)) return 4;
    return 5;
  }

  function binaryNotice(rel) {
    notices.push(pathNotice(rel, { code: "binary-source-skipped", message: name => `Skipped ${name} because it looks binary.`, actionable: false }));
  }

  function recordOversized(file, size, binary = false, incompletePrefix = false) {
    const { rel, absolute } = file;
    if (binary) {
      binaryNotice(rel);
    } else {
      const reference = isIntentionalReferenceData(rel);
      const qualifier = incompletePrefix ? " The byte budget ended before its type could be determined." : "";
      notices.push(pathNotice(rel, {
        code: "oversized-text",
        message: name => `Skipped ${name}; it exceeds ${limits.maxFileBytes} bytes.${qualifier}`,
        actionable: !reference,
        ...(incompletePrefix ? {} : { classification: reference ? "reference-data" : "unclassified-text" }),
      }));
    }
    files.push({ rel, absolute, size, binary, skipped: true, text: "", digest: `${binary ? "binary" : "oversized"}:${size}` });
  }

  walk(root);
  listing = false;
  if (listingCutShort) notices.push({
    code: "file-not-checked", actionable: false,
    message: "Directory listing stopped early. Only files found so far could be checked.",
  });
  for (const file of pending) file.rank = priority(file);
  pending.sort((a, b) => a.rank - b.rank || compareNames(a.rel, b.rel));
  if (pending.length > limits.maxFiles) budget.stop("files");
  let textFull = false;
  let hasSourceToJudge = false;
  let reservedCutoff = false;
  function readExpired() {
    if (!reserveForRules || !hasSourceToJudge) return timeExpired();
    if (!budget.expired(0.75)) return false;
    if (!timeExpired()) reservedCutoff = true;
    return true;
  }
  for (let index = 0; index < pending.length && !readExpired(); index++) {
    const { rel, absolute, ext, protectedFile, link } = pending[index];
    const admitted = index < limits.maxFiles;
    if (!admitted && !link) continue;
    if (link) {
      reportLink(rel, absolute, admitted && !textFull);
      continue;
    }
    const codeSource = !protectedFile && isCodeSource(rel, profile);
    let stat;
    try { stat = fs.lstatSync(absolute); } catch (error) {
      unread.delete(rel);
      if (error?.code === "ENOENT") testSourcePaths.delete(rel);
      else {
        if (codeSource) failedSources.add(rel);
        incompleteDirectories.add(path.posix.dirname(rel));
        recordUnreadableEntry(rel, error);
      }
      continue;
    }
    if (stat.isSymbolicLink()) {
      unread.delete(rel);
      testSourcePaths.delete(rel);
      reportLink(rel, absolute, !textFull);
      continue;
    }
    if (!stat.isFile()) {
      unread.delete(rel);
      testSourcePaths.delete(rel);
      incompleteDirectories.add(path.posix.dirname(rel));
      continue;
    }
    if (readExpired()) break;
    const language = OTHER_LANGUAGES.get(ext);
    if (!textFull && language) otherLanguages.add(language);
    if (protectedFile) {
      // A name independently protected as .env.* stays unopened.
      const keyDocument = !textFull && /\.key$/i.test(rel) && !/(?:^|\/)\.env\./i.test(rel) &&
        hasZipSignature(absolute, stat, readExpired);
      if (keyDocument) notices.push(withProjectText({
        code: "zip-key-document", actionable: false,
      }, format => ({ message: `Skipped ${format(rel)}: ZIP-format .key document.` })));
      files.push({ rel, absolute, size: stat.size, secret: !keyDocument, keyDocument, binary: true, skipped: true,
        text: "", digest: `${keyDocument ? "binary" : "secret"}:${stat.size}` });
      continue;
    }
    if (BINARY_EXT.has(ext)) {
      binaryNotice(rel);
      files.push({ rel, absolute, size: stat.size, binary: true, skipped: false, text: "", digest: `binary:${stat.size}` });
      continue;
    }
    if (textFull) continue;

    let fd;
    let charged = 0;
    try {
      if (fs.realpathSync(absolute) !== absolute) throw new Error("File changed");
      if (readExpired()) break;
      fd = fs.openSync(absolute, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      if (readExpired()) break;
      const opened = fs.fstatSync(fd);
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) throw new Error("File changed");
      if (readExpired()) break;

      const size = opened.size;
      const oversized = size > limits.maxFileBytes;
      const remaining = limits.maxTotalBytes - totalBytes;
      const prefixSize = Math.min(size, ext ? 8192 : 8000);
      const prefix = Buffer.alloc(prefixSize);
      let offset = 0;
      while (offset < prefix.length && !readExpired()) {
        const count = fs.readSync(fd, prefix, offset, prefix.length - offset, offset);
        if (count === 0) throw new Error("File changed");
        offset += count;
        if ((ext !== ".ts" || prefix[0] !== 0x47) && prefix.subarray(offset - count, offset).includes(0)) break;
      }
      const sample = prefix.subarray(0, offset);
      const sourceOrManifest = SOURCE_EXT.has(ext) || ext === ".json" || ext === ".webmanifest";
      const transportStream = ext === ".ts" && isTransportStream(sample, size);
      const binary = transportStream || sample.includes(0) || (sourceOrManifest && hasUtf16Mark(sample));
      if (binary) {
        unread.delete(rel);
        if (transportStream) testSourcePaths.delete(rel);
        if (!transportStream && codeSource && BINARY_SOURCE_EXT.has(ext)) failedSources.add(rel);
        binaryNotice(rel);
        const entry = { rel, absolute, size, binary: true, transportStream, skipped: oversized, text: "", digest: `binary:${size}` };
        if (path.basename(rel) === "package.json" && !oversized) entry.packageProblem = packageReadProblem(sample);
        files.push(entry);
        continue;
      }

      if (oversized) {
        const incompletePrefix = !ext && remaining < prefixSize;
        if (!ext) charged = Math.min(offset, remaining);
        if (offset < prefix.length) break;
        recordOversized({ rel, absolute }, size, false, incompletePrefix);
        if (incompletePrefix) { budget.stop("bytes"); textFull = true; }
        continue;
      }
      if (size > remaining) {
        budget.stop("bytes");
        textFull = true;
        continue;
      }

      charged = offset;
      const buffer = size === prefix.length ? prefix : Buffer.alloc(size);
      if (buffer !== prefix) prefix.copy(buffer, 0, 0, offset);
      while (offset < size && !readExpired()) {
        const count = fs.readSync(fd, buffer, offset, size - offset, offset);
        if (count === 0) throw new Error("File changed");
        offset += count;
        charged = offset;
      }
      if (offset !== size) break;
      // If the last byte met the deadline record exactly that read. No re-stat
      // may start after expiry; otherwise verify that the file is still stable.
      if (!readExpired() && fs.fstatSync(fd).size !== size) throw new Error("File changed");
      unread.delete(rel);
      const entry = { rel, absolute, size, binary: false, skipped: false, text: buffer.toString("utf8"), digest: hash(buffer) };
      if (path.basename(rel) === "package.json") entry.packageProblem = packageReadProblem(buffer);
      files.push(entry);
      if (pending[index].rank > 0 && pending[index].rank < 4) hasSourceToJudge = true;
    } catch (error) {
      unread.delete(rel);
      if (error?.code === "ENOENT") {
        testSourcePaths.delete(rel);
        continue;
      }
      if (codeSource) failedSources.add(rel);
      if (rel === "package.json") packageReadError = ["EACCES", "EPERM"].includes(error?.code) ? "access was denied" : "the file read failed";
      notices.push(pathNotice(rel, {
        code: "unreadable-file", message: name => `Could not read ${name} (${filesystemErrorCode(error)}).`,
      }));
    } finally {
      totalBytes += charged;
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  if (reservedCutoff) notices.push({
    code: "file-not-checked", actionable: false,
    message: "File reading stopped early to leave processing time for the source checks.",
  });
  if (unreadableCount) {
    const errors = [...unreadableErrors].map(([code, count]) => `${code}: ${count}`).join(", ");
    const examples = unreadableEntries.slice(0, 10);
    const exampleTexts = format => examples.map(({ rel, code }) => `${format(rel)} (${code})`);
    const rest = unreadableCount > examples.length ? `, and ${unreadableCount - examples.length} more` : "";
    const heading = `Could not inspect ${unreadableCount} ${unreadableCount === 1 ? "entry" : "entries"} (${errors}):`;
    const notice = withProjectText({ code: "unreadable-entry", count: unreadableCount, actionable: true }, format => ({
      message: `${heading} ${exampleTexts(format).join(", ")}${rest}.`,
    }));
    notices.push(withNoticePaths(notice, unreadableEntries.map(({ rel }) => rel), heading, exampleTexts(quoteProjectValue)));
  }
  if (nestedPackages.length) {
    nestedPackages.sort();
    const count = nestedPackages.length;
    const displayed = nestedPackages.slice(0, 10);
    const rest = count > displayed.length ? `, and ${count - displayed.length} more` : "";
    const heading = `${count} nested package${count === 1 ? " was" : "s were"} not judged:`;
    const message = (label, format) => `${label} ${displayed.map(format).join(", ")}${rest}.`;
    const notice = withTerminalText({
      code: "nested-packages-not-judged", actionable: false,
      message: message("Nested packages were not judged:", String),
    }, { message: message(heading, quoteProjectValue) });
    notices.push(withNoticePaths(notice, nestedPackages, heading));
  }
  for (const [folders, code, label] of [
    [excludedFolders, "folders-not-judged", "Code rules excluded"],
    [ignoredFolders, "git-ignored-folders", "Git ignore rules excluded"],
  ]) {
    if (!folders.size) continue;
    const paths = [...folders].sort();
    const heading = `${label} ${folders.size} folder${folders.size === 1 ? "" : "s"}:`;
    const message = (limit, format) => {
      const displayed = paths.slice(0, limit);
      const rest = displayed.length === paths.length ? "" : `, and ${paths.length - displayed.length} more`;
      return `${heading} ${displayed.map(format).join(", ")}${rest}.`;
    };
    const notice = withTerminalText({
      code, actionable: false, message: message(code === "git-ignored-folders" ? 20 : 10, String),
    }, { message: message(10, quoteProjectValue) });
    notices.push(withNoticePaths(notice, paths, heading));
  }
  const unappliedLines = ignoreRules.unappliedLines;
  if (unappliedLines.length) {
    const detail = (format, { file, line, pattern }) => `${format(file)}:${line} ${format(pattern)}`;
    const examples = unappliedLines.slice(0, 10).map(line => detail(quoteProjectValue, line));
    const heading = `Broad Git ignore lines not applied to folders (${unappliedLines.length}):`;
    const notice = withTerminalText({
      code: "ignore-lines-not-applied", actionable: false,
      message: `Broad Git ignore lines not applied to folders: ${unappliedLines.map(line => detail(JSON.stringify, line)).join(", ")}.`,
    }, { message: `${heading} ${examples.join(", ")}.` });
    notices.push(withNoticePaths(notice, [...new Set(unappliedLines.map(({ file }) => file))], heading, examples));
  }
  for (const { file, skipped } of ignoreRules.overLimitFiles) {
    const count = skipped.toLocaleString("en-US");
    notices.push(withProjectText({ code: "ignore-lines-not-applied", actionable: false }, format => ({
      message: `${count} ${skipped === 1 ? "line" : "lines"} past the 1,000-line limit in ${format(file)}`,
    })));
  }
  files.sort((a, b) => compareNames(a.rel, b.rel));
  const limitNotice = budget.notice();
  if (limitNotice) notices.push(limitNotice);
  return { files, notices, ignoreRules, unreadSources: [...unread].sort(), linkCount, otherLanguages, testSourcePaths,
    limited: Boolean(limitNotice), listingCutShort, failedSources, totalBytes, workerPaths, incompleteDirectories,
    packageReadError, durationMs: budget.duration() };
}

module.exports = { collectProject, displayPath, compareNames, inside, hash, isIntentionalReferenceData,
  ROOT_OUTPUT_DIRS, SOURCE_EXT, OTHER_LANGUAGES, isCodeSource, isRuntimeSource, isTestPath, isNonProductionSource };
