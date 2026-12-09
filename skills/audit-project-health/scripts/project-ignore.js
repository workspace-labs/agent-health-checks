"use strict";

const path = require("node:path");
const { isUtf8 } = require("node:buffer");
const { gitInfoExclude, readIgnoreFile } = require("./project-context");

const FOLDER_WILDCARDS = new Set(["*", "/*", "**", "*/"]);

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
  return pattern.replace(/\\\//g, "/").split("/");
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
  return { negated, directoryOnly, basenameOnly, parts, broad: !negated && FOLDER_WILDCARDS.has(pattern) };
}

function segmentMatches(tokens, name) {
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
  let bytesRead = 0;

  function read(file, base) {
    const remaining = limits.maxTotalBytes - bytesRead;
    if (remaining <= 0 || timeExpired()) return null;
    const budget = { maxFileBytes: limits.maxFileBytes, maxTotalBytes: remaining };
    const bytes = file === ".git/info/exclude"
      ? gitInfoExclude(root, budget, timeExpired)
      : readIgnoreFile(path.join(root, ...file.split("/")), budget, timeExpired);
    if (!bytes) return null;
    bytesRead += bytes.length;
    if (bytes.includes(0) || !isUtf8(bytes)) return null;
    const rules = [];
    for (const [index, raw] of bytes.toString("utf8").replace(/^\uFEFF/, "").split(/\r?\n/).entries()) {
      if (timeExpired()) return null;
      const line = withoutTrailingSpace(raw);
      if (!line || line.startsWith("#")) continue;
      const rule = compileRule(line);
      if (!rule) continue;
      if (rule.broad) unappliedLines.push({ file, line: index + 1, pattern: line });
      rules.push(rule);
    }
    byFolder.set(base, byFolder.get(base).concat(rules));
    return bytes;
  }

  function readDirectory(directory, entries) {
    const base = path.relative(root, directory).split(path.sep).join("/");
    if (byFolder.has(base) || timeExpired()) return {};
    byFolder.set(base, []);
    const exclude = !base && entries.some(entry => entry.name === ".git" && entry.isDirectory())
      ? read(".git/info/exclude", base) : null;
    const ignore = entries.some(entry => entry.name === ".gitignore" && entry.isFile())
      ? read(base ? base + "/.gitignore" : ".gitignore", base) : null;
    return { exclude, ignore };
  }

  function ignored(rel, directory, includeBroad = false, direct = false, onlyDirectoryRule = false) {
    const names = rel.split("/");
    // Check each ancestor first. Git cannot re-include a child of an ignored
    // directory, even if a later pattern spells out that exact child.
    for (let depth = direct ? names.length : 1; depth <= names.length; depth++) {
      const isDirectory = depth < names.length || directory;
      let excluded = false;
      let directoryRule = false;
      for (let baseDepth = 0; baseDepth < depth; baseDepth++) {
        const rules = byFolder.get(names.slice(0, baseDepth).join("/"));
        if (!rules) continue;
        const localPath = names.slice(baseDepth, depth).join("/");
        for (const rule of rules) {
          if (timeExpired()) return false;
          if ((!rule.directoryOnly || isDirectory) && (includeBroad || !rule.broad) &&
              ruleMatches(rule, localPath, timeExpired)) {
            excluded = !rule.negated;
            directoryRule = rule.directoryOnly;
          }
        }
      }
      if (timeExpired()) return false;
      if (excluded) return !onlyDirectoryRule || directoryRule;
    }
    return false;
  }
  return {
    readDirectory,
    ignoresDirectory: rel => ignored(rel, true),
    matchesDirectory: (rel, onlyDirectoryRule = false) => ignored(rel, true, false, true, onlyDirectoryRule),
    ignoresFile: rel => ignored(rel, false, true),
    unappliedLines,
  };
}

module.exports = { createIgnoreRules };
