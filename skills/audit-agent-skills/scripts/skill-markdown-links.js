"use strict";

const names = require("./html-named-references");

const maxNesting = 32;
const punctuation = /[!-/:-@\[-`{-~]/;
const escapeOrEntity = /\\([!-/:-@\[-`{-~])|&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,31}));/g;

function decodeDestination(raw) {
  return raw.replace(escapeOrEntity, (source, escaped, decimal, hex, name) => {
    if (escaped) return escaped;
    if (name) return Object.hasOwn(names, name) ? names[name] : source;
    const point = decimal ? Number(decimal) : parseInt(hex, 16);
    return !point || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff) ? "\ufffd" : String.fromCodePoint(point);
  });
}

// Match each opening bracket to the position after ](. A single pass also
// bounds work on unmatched brackets and refuses labels deeper than our limit.
function linkOpenings(line, inCode) {
  const after = new Map();
  if (!line.includes("](")) return after;
  // Overwriting a frame is safe: a label with 32 more open brackets
  // inside it already exceeds the limit. New links after unmatched openers
  // still have their own frame, even on the same line.
  const stack = [];
  let depth = 0;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === "\\" && punctuation.test(line[i + 1] || "")) {
      i++;
      continue;
    }
    if (char !== "[" && char !== "]") continue;
    const code = Boolean(inCode(i));
    const top = depth ? stack[(depth - 1) % maxNesting] : undefined;
    if (code && top?.depth === depth && !top.code) continue;
    if (char === "[") {
      stack[depth % maxNesting] = { start: i, depth: depth + 1, code };
      depth++;
    } else if (depth) {
      if (top.depth === depth && line[i + 1] === "(") after.set(top.start, i + 2);
      depth--;
    }
  }
  return after;
}

function destinationAt(line, start) {
  const angle = line[start] === "<";
  const first = angle ? start + 1 : start;
  let depth = 0, end = first;
  for (; end < line.length; end++) {
    const char = line[end];
    if (char === "\\" && punctuation.test(line[end + 1] || "")) end++;
    else if (angle) {
      if (char === "<") return;
      if (char === ">") break;
    } else if (/\s/.test(char) || (char === ")" && !depth)) break;
    else if (char === "(" && ++depth > maxNesting) return;
    else if (char === ")") depth--;
  }
  if (end === first || depth || (angle && line[end] !== ">")) return;
  const spelling = line.slice(first, end);
  const value = decodeDestination(spelling);
  // An escaped brace, for example, names a literal file. Keep treating
  // unescaped template spellings and wildcards as examples in the resolver.
  const literalPunctuation = /[<>{}*]/.test(value) && !/[<>{}*]/.test(spelling.replace(escapeOrEntity, ""));
  return { value, literalPunctuation, end: end + (angle ? 1 : 0) };
}

function inlineDestination(lines, i, after) {
  const line = lines[i];
  let destinationLine = i;
  let offset = after;
  while (offset < line.length && /\s/.test(line[offset])) offset++;
  if (offset === line.length && i + 1 < lines.length) {
    destinationLine++;
    offset = lines[destinationLine].search(/\S/);
    if (offset < 0) return;
  }
  const dest = destinationAt(lines[destinationLine], offset);
  if (!dest) return;
  let lastLine = destinationLine;
  let endOffset = dest.end;
  const suffix = lines[lastLine].slice(endOffset);
  const closing = /^\s*(?:"[^"]*"|'[^']*'|\([^()]*\))?\s*\)/;
  let end = suffix.match(closing);
  if (!end && /^\s*(?:"[^"]*"|'[^']*'|\([^()]*\))?\s*$/.test(suffix) && lastLine + 1 < lines.length) {
    lastLine++;
    endOffset = 0;
    end = lines[lastLine].match(closing);
  }
  if (!end) return;
  return { ...dest, lastLine, after: endOffset + end[0].length };
}

module.exports = { linkOpenings, destinationAt, inlineDestination };
