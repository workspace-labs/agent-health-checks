"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { isUtf8 } = require("node:buffer");

// .git is never traversed. Read only its bounded, regular info/exclude file,
// after checking each component so linked Git metadata cannot supply exclusions.
function gitInfoExclude(root, limits, timeExpired) {
  const git = path.join(root, ".git");
  const info = path.join(git, "info");
  try {
    if (timeExpired() || !fs.lstatSync(git).isDirectory() || timeExpired() || !fs.lstatSync(info).isDirectory()) return undefined;
    return readIgnoreFile(path.join(info, "exclude"), limits, timeExpired);
  } catch (error) { return error?.code === "ENOENT" ? undefined : null; }
}

function readIgnoreFile(file, limits, timeExpired) {
  let descriptor;
  try {
    const listed = timeExpired() ? null : fs.lstatSync(file);
    if (!listed) return null;
    if (!listed.isFile()) return undefined;
    if (timeExpired() || fs.realpathSync(file) !== file || timeExpired()) return null;
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    if (timeExpired()) return null;
    const stat = fs.fstatSync(descriptor);
    if (timeExpired() || !stat.isFile() || stat.ino !== listed.ino || stat.dev !== listed.dev ||
        stat.size > Math.min(limits.maxFileBytes, limits.maxTotalBytes)) return null;
    // The extra byte detects growth; a partial read cannot prove that no negation follows.
    const bytes = Buffer.alloc(stat.size + 1);
    const count = fs.readSync(descriptor, bytes, 0, bytes.length, 0);
    return count === stat.size && !timeExpired() ? bytes.subarray(0, count) : null;
  } catch (error) { return error?.code === "ENOENT" ? undefined : null; }
  finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
}

function withoutTrailingSpace(line) {
  let end = line.length;
  while (line[end - 1] === " ") {
    let start = end - 1;
    while (line[start - 1] === "\\") start--;
    if ((end - 1 - start) % 2 === 1) break;
    end--;
  }
  return line.slice(0, end);
}

function characterSet(segment, start) {
  let cursor = start + 1;
  const negate = segment[cursor] === "!" || segment[cursor] === "^";
  if (negate) cursor++;
  const members = [];
  while (cursor < segment.length && (segment[cursor] !== "]" || !members.length)) {
    let character = segment[cursor++];
    let escaped = false;
    if (character === "\\") {
      character = segment[cursor++];
      escaped = true;
      if (!character) return null;
    }
    members.push({ character, escaped });
  }
  if (segment[cursor] !== "]") return null;
  const ranges = [];
  for (let index = 0; index < members.length; index++) {
    const first = members[index].character;
    const dash = members[index + 1];
    if (dash?.character === "-" && !dash.escaped && members[index + 2]) {
      ranges.push([first, members[index + 2].character]);
      index += 2;
    } else {
      ranges.push([first, first]);
    }
  }
  return { negate, ranges, end: cursor };
}

function compileSegment(segment) {
  if (!/[*?\\\[]/.test(segment)) return segment;
  const tokens = [];
  for (let index = 0; index < segment.length; index++) {
    const character = segment[index];
    if (character === "\\") {
      if (++index === segment.length) return null;
      tokens.push({ literal: segment[index] });
    } else if (character === "*") {
      if (tokens.at(-1)?.star !== true) tokens.push({ star: true });
    } else if (character === "?") {
      tokens.push({ any: true });
    } else if (character === "[") {
      const set = characterSet(segment, index);
      if (!set) return null;
      tokens.push(set);
      index = set.end;
    } else {
      tokens.push({ literal: character });
    }
  }
  return tokens;
}

function patternParts(pattern) {
  // An escaped slash still denotes a path separator. Splitting before compiling
  // makes it impossible for any single-component wildcard to cross that boundary.
  const parts = pattern.split("/");
  for (let index = 0; index < parts.length - 1; index++) {
    const component = parts[index];
    let end = component.length;
    while (component[end - 1] === "\\") end--;
    if ((component.length - end) % 2) parts[index] = component.slice(0, -1);
  }
  return parts;
}

function compileRule(line) {
  const negated = line.startsWith("!");
  const pattern = negated ? line.slice(1) : line;
  const directoryOnly = pattern.endsWith("/");
  const body = directoryOnly ? pattern.slice(0, -1) : pattern;
  const basenameOnly = !body.includes("/");
  const segments = patternParts(body.startsWith("/") ? body.slice(1) : body);
  if (!segments.length || segments.some(segment => !segment)) return null;
  const parts = segments.map(segment => !basenameOnly && segment === "**" ? "*" : compileSegment(segment));
  if (parts.includes(null)) return null;
  // A globstar component uses the "*" marker. Other wildcard-only components
  // have no literal tokens, including literals introduced by a backslash escape.
  const broad = parts.every(part => part === "*" ||
    (Array.isArray(part) && part.every(token => token.literal === undefined)));
  return { negated, directoryOnly, basenameOnly, parts, broad };
}

function segmentMatches(tokens, name) {
  if (typeof tokens === "string") return tokens === name;
  // Remember the last star and extend its match as needed. Avoid evaluating an
  // untrusted wildcard as a regular expression with exponential backtracking.
  let index = 0;
  let tokenIndex = 0;
  let star = -1;
  let starEnd = 0;
  while (index < name.length) {
    const token = tokens[tokenIndex];
    const character = name[index];
    if (token?.star) {
      star = tokenIndex++;
      starEnd = index;
    } else if (token && (token.literal === character || token.any ||
        (token.ranges && token.ranges.some(([first, last]) => first <= character && character <= last) !== token.negate))) {
      index++;
      tokenIndex++;
    } else if (star >= 0) {
      index = ++starEnd;
      tokenIndex = star + 1;
    } else {
      return false;
    }
  }
  for (; tokens[tokenIndex]?.star; tokenIndex++) { /* a star may match an empty suffix */ }
  return tokenIndex === tokens.length;
}

function ruleMatches(rule, localPath, timeExpired) {
  const names = localPath.split("/");
  if (rule.basenameOnly) return segmentMatches(rule.parts[0], names.at(-1));
  let previous = new Uint8Array(names.length + 1);
  previous[0] = 1;
  for (const [index, part] of rule.parts.entries()) {
    if (timeExpired()) return false;
    const next = new Uint8Array(names.length + 1);
    if (part === "*") {
      // An interior globstar consumes zero or more components. A trailing
      // globstar starts inside its parent, not on the parent itself.
      const trailing = index === rule.parts.length - 1;
      next[0] = trailing ? 0 : previous[0];
      for (let name = 1; name <= names.length; name++) {
        next[name] = previous[name - 1] || next[name - 1] || (!trailing && previous[name]);
      }
    } else {
      for (let name = 1; name <= names.length; name++) {
        if (previous[name - 1] && segmentMatches(part, names[name - 1])) next[name] = 1;
      }
    }
    if (!next.includes(1)) return false;
    previous = next;
  }
  return previous[names.length] === 1;
}

function createIgnoreRules(root, limits, timeExpired) {
  const byFolder = new Map();
  const unappliedLines = [];
  const overLimitFiles = [];
  let bytesRead = 0;

  function store(base, rules) {
    if (rules.length) byFolder.set(base, (byFolder.get(base) || []).concat(rules));
  }

  function read(file, base) {
    if (timeExpired()) return;
    const remaining = limits.maxTotalBytes - bytesRead;
    const budget = { maxFileBytes: limits.maxFileBytes, maxTotalBytes: remaining };
    const bytes = file === ".git/info/exclude"
      ? gitInfoExclude(root, budget, timeExpired)
      : readIgnoreFile(path.join(root, ...file.split("/")), budget, timeExpired);
    if (bytes === undefined) return;
    if (bytes) bytesRead += bytes.length;
    if (!bytes || bytes.includes(0) || !isUtf8(bytes)) {
      // An unread regular file might negate an earlier match, so it cannot
      // establish exclusion by inheriting the previous rule alone.
      store(base, [{ unread: true }]);
      return;
    }
    const rules = [];
    const broadLines = [];
    let ruleLines = 0;
    let skippedNegation = false;
    for (const [index, raw] of bytes.toString("utf8").replace(/^\uFEFF/, "").split(/\r?\n/).entries()) {
      if (timeExpired()) return null;
      const line = withoutTrailingSpace(raw);
      if (!line || line.startsWith("#")) continue;
      if (++ruleLines > 1000) {
        if (line.startsWith("!")) skippedNegation = true;
        continue;
      }
      const rule = compileRule(line);
      if (!rule) continue;
      if (rule.broad) broadLines.push({ file, line: index + 1, pattern: line });
      rules.push(rule);
    }
    if (ruleLines > 1000) overLimitFiles.push({ file, skipped: ruleLines - 1000 });
    // A later negation may re-include a folder hidden by the prefix or another ignore file.
    // Treat this file as unread instead of letting the partial rules hide that folder.
    if (skippedNegation) store(base, [{ unread: true }]);
    else {
      unappliedLines.push(...broadLines);
      store(base, rules);
    }
  }

  function readDirectory(directory, entries) {
    const base = path.relative(root, directory).split(path.sep).join("/");
    if (timeExpired()) return;
    if (!base && entries.some(entry => entry.name === ".git" && entry.isDirectory())) read(".git/info/exclude", base);
    if (entries.some(entry => entry.name === ".gitignore" && entry.isFile())) read(base ? base + "/.gitignore" : ".gitignore", base);
  }

  function ignored(rel, directory, includeBroad, parentIncluded, onlyDirectoryRule = false) {
    if (!byFolder.size) return false;
    const names = rel.split("/");
    // Check each ancestor first. Git cannot re-include a child of an ignored
    // directory, even if a later pattern spells out that exact child.
    for (let depth = parentIncluded ? names.length : 1; depth <= names.length; depth++) {
      const isDirectory = depth < names.length || directory;
      let excluded = false;
      let directoryRule = false;
      for (let baseDepth = 0; baseDepth < depth; baseDepth++) {
        const rules = byFolder.get(names.slice(0, baseDepth).join("/"));
        if (!rules) continue;
        const localPath = names.slice(baseDepth, depth).join("/");
        for (const rule of rules) {
          if (timeExpired()) return false;
          if (rule.unread) excluded = null;
          else if ((!rule.directoryOnly || isDirectory) && (includeBroad || !rule.broad) &&
              ruleMatches(rule, localPath, timeExpired)) {
            excluded = !rule.negated;
            directoryRule = rule.directoryOnly;
          }
        }
      }
      if (excluded === null || timeExpired()) return false;
      if (excluded) return !onlyDirectoryRule || directoryRule;
    }
    return false;
  }
  return {
    readDirectory,
    ignoresDirectory: rel => ignored(rel, true, false, false),
    matchesDirectory: (rel, onlyDirectoryRule = false) => ignored(rel, true, false, true, onlyDirectoryRule),
    ignoresFile: rel => ignored(rel, false, true),
    unappliedLines,
    overLimitFiles,
  };
}

module.exports = { createIgnoreRules };
