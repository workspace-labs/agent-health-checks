"use strict";

const QUALIFIED_NAME = String.raw`[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*`;
const LOAD_PREFIX = new RegExp(String.raw`(?:(?:return\s+)|(?:(?:const|let|var)\s+)?${QUALIFIED_NAME}\s*=\s*)?((?:\(\s*)*)(?:await\s+)?`, "y");
const LOAD_MEMBER = /(?:\?\.|\.)\s*[A-Za-z_$][\w$]*/y;
const EXISTS_SYNC = new RegExp(String.raw`(?:${QUALIFIED_NAME}\s*\.\s*)?existsSync\s*\(`, "y");
const JOIN_FROM_FILE = /path\s*\.\s*join\s*\(\s*__dirname\s*,/y;
const LINE_BREAK = /\r\n?|[\n\u2028\u2029]/g;

function guardPrefix(source, start) {
  LOAD_PREFIX.lastIndex = start;
  const match = LOAD_PREFIX.exec(source);
  return { start: LOAD_PREFIX.lastIndex, wraps: match[1].replace(/\s/g, "").length };
}

// Inspect only delimiters, quoted data and trivia near a candidate guard. An
// unfamiliar expression does not supply evidence of an optional load.
function conditionAt(source, opening, skipTrivia, readLiteral, timeExpired) {
  const terms = [];
  let term = skipTrivia(source, opening + 1);
  let depth = 1;
  let nextTimeCheck = term + 8192;
  for (let index = term; index < source.length; index = skipTrivia(source, index + 1)) {
    if (timeExpired && index >= nextTimeCheck) {
      if (timeExpired()) return null;
      nextTimeCheck = index + 8192;
    }
    const char = source[index];
    if (char === "'" || char === '"' || char === "`") {
      const literal = readLiteral(source, index, true);
      if (!literal) return null;
      index = literal.end - 1;
    } else if (char === "(") depth++;
    else if (char === ")" && --depth === 0) {
      terms.push({ start: term, end: index });
      return { end: index + 1, terms };
    } else if (depth === 1 && char === "&" && source[index + 1] === "&") {
      terms.push({ start: term, end: index });
      term = skipTrivia(source, index + 2);
      index++;
    } else if (depth === 1 && (char === "?" || char === "," || source.startsWith("||", index))) return null;
    else if (char === "/" || char === ";" || char === "{" || char === "}") return null;
  }
  return null;
}

function isFileAnchor(source, index, skipTrivia) {
  const words = source.startsWith("__filename", index) ? ["__filename"] : ["import", ".", "meta", ".", "url"];
  for (const word of words) {
    if (!source.startsWith(word, index)) return false;
    index = skipTrivia(source, index + word.length);
  }
  return source[index] === ")";
}

function checkedPath(source, start, skipTrivia, readLiteral) {
  EXISTS_SYNC.lastIndex = start;
  if (!EXISTS_SYNC.test(source)) return null;
  const argument = skipTrivia(source, EXISTS_SYNC.lastIndex);
  JOIN_FROM_FILE.lastIndex = argument;
  const joined = JOIN_FROM_FILE.test(source);
  const literal = readLiteral(source, joined ? skipTrivia(source, JOIN_FROM_FILE.lastIndex) : argument, true);
  if (!literal) return null;
  let close = skipTrivia(source, literal.end);
  if (joined && source[close] === ")") close = skipTrivia(source, close + 1);
  return source[close] === ")" ? { spec: literal.spec, end: skipTrivia(source, close + 1) } : null;
}

function loadEnd(source, callEnd, wraps, skipTrivia) {
  if (source[callEnd] !== ")") return -1;
  let end = skipTrivia(source, callEnd + 1);
  while (wraps && source[end] === ")") {
    wraps--;
    end = skipTrivia(source, end + 1);
  }
  if (wraps) return -1;
  LOAD_MEMBER.lastIndex = end;
  while (LOAD_MEMBER.test(source)) {
    end = skipTrivia(source, LOAD_MEMBER.lastIndex);
    LOAD_MEMBER.lastIndex = end;
  }
  return end;
}

function createImportGuards(source, words, blockEnds, ternaryHeads, skipTrivia, readLiteral, timeExpired) {
  const tryStarts = new Map();
  const ifStarts = new Map();
  const trueArms = new Map();
  const shortCircuits = new Map();
  const guardedSpans = new Map();
  const hasExistenceCheck = source.includes("existsSync");
  let reanchored = false;
  let firstLineEnd = -1;
  let secondLineEnd = -1;

  function nextLineEnd(index) {
    if (index >= firstLineEnd) {
      LINE_BREAK.lastIndex = index;
      firstLineEnd = LINE_BREAK.exec(source)?.index ?? source.length;
      secondLineEnd = firstLineEnd === source.length ? source.length : LINE_BREAK.exec(source)?.index ?? source.length;
    }
    return secondLineEnd;
  }

  function registerIfGuard(opening) {
    const condition = conditionAt(source, opening, skipTrivia, readLiteral, timeExpired);
    // An unfamiliar condition is local; a deadline inside it stops the file.
    if (!condition) return !timeExpired?.();
    const checked = new Map();
    let terms = 0;
    for (const term of condition.terms) {
      if (++terms % 1000 === 0 && timeExpired?.()) return false;
      const check = checkedPath(source, term.start, skipTrivia, readLiteral);
      if (check && check.end === term.end) checked.set(check.spec, nextLineEnd(term.start));
    }
    if (!checked.size) return;
    const body = skipTrivia(source, condition.end);
    if (source[body] !== "{") {
      const prefix = guardPrefix(source, body);
      const guarded = [...checked].filter(([, end]) => prefix.start < end).map(([spec]) => spec);
      if (guarded.length) ifStarts.set(prefix.start, new Set(guarded));
      return;
    }
    const blockEnd = blockEnds.get(body);
    if (blockEnd === undefined) return;
    for (const [spec, lineEnd] of checked) {
      const end = Math.min(blockEnd, lineEnd);
      if (body >= end) continue;
      if (!guardedSpans.has(spec)) guardedSpans.set(spec, { spans: [], cursor: 0 });
      const { spans } = guardedSpans.get(spec);
      if (spans.at(-1)?.end >= body) spans.at(-1).end = Math.max(spans.at(-1).end, end);
      else spans.push({ start: body, end });
    }
  }

  let candidates = 0;
  for (const { word, index } of words) {
    if (++candidates % 1000 === 0 && timeExpired?.()) return null;
    const next = skipTrivia(source, index + word.length);
    if (word === "require") {
      if (source[next] !== "=") continue;
      const constructor = skipTrivia(source, next + 1);
      if (!source.startsWith("createRequire", constructor)) continue;
      const args = skipTrivia(source, constructor + "createRequire".length);
      if (source[args] === "(" && !isFileAnchor(source, skipTrivia(source, args + 1), skipTrivia)) reanchored = true;
      continue;
    }
    if (word === "try" && source[next] === "{") {
      const prefix = guardPrefix(source, skipTrivia(source, next + 1));
      tryStarts.set(prefix.start, prefix.wraps);
    }
    if (hasExistenceCheck && word === "if" && source[next] === "(" && registerIfGuard(next) === false) return null;
  }

  // Start at a lexical expression boundary so `!existsSync(...)` and
  // `ready || existsSync(...)` cannot masquerade as a direct condition.
  for (const head of ternaryHeads) {
    if (++candidates % 1000 === 0 && timeExpired?.()) return null;
    const check = checkedPath(source, skipTrivia(source, head), skipTrivia, readLiteral);
    if (!check) continue;
    if (source.startsWith("&&", check.end)) {
      const right = guardPrefix(source, skipTrivia(source, check.end + 2));
      shortCircuits.set(right.start, check.spec);
    } else if (source[check.end] === "?" && ![".", "?"].includes(source[check.end + 1])) {
      const positive = guardPrefix(source, skipTrivia(source, check.end + 1));
      trueArms.set(positive.start, { spec: check.spec, wraps: positive.wraps });
    }
  }

  function isOptional(index, spec, callEnd) {
    if (ifStarts.get(index)?.has(spec) || shortCircuits.get(index) === spec) return true;
    const positive = trueArms.get(index);
    if (positive?.spec === spec && source[loadEnd(source, callEnd, positive.wraps, skipTrivia)] === ":") return true;
    const group = guardedSpans.get(spec);
    if (group) {
      while (group.spans[group.cursor]?.end <= index) group.cursor++;
      if (group.spans[group.cursor]?.start < index) return true;
    }
    const wrappers = tryStarts.get(index);
    if (wrappers === undefined) return false;
    let end = loadEnd(source, callEnd, wrappers, skipTrivia);
    if (source[end] === ";") end = skipTrivia(source, end + 1);
    if (source[end] !== "}") return false;
    const catcher = skipTrivia(source, end + 1);
    return source.startsWith("catch", catcher) && ["{", "("].includes(source[skipTrivia(source, catcher + 5)]);
  }

  return { isOptional, reanchored };
}

module.exports = { createImportGuards };
