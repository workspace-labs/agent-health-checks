"use strict";

const digit = character => character !== undefined && character >= "0" && character <= "9";
const hex = /^[0-9a-f]$/i;
const escapes = new Set(['"', "\\", "/", "b", "f", "n", "r", "t"]);
const literals = { t: "true", f: "false", n: "null" };
const states = {
  root: { start: "value", next: "end" },
  array: { start: "first-array-value", next: "array-delimiter" },
  object: { start: "first-key", next: "object-delimiter" },
};

// JSON.parse remains responsible for parsing. This walk locates the first
// invalid token without relying on a runtime's diagnostic or recursive stack.
function invalidIndex(text) {
  let index = 0;
  const frames = ["root"];
  let state = "value";
  const skipSpace = /[ \t\r\n]*/y;

  function string() {
    for (index++; index < text.length; index++) {
      const character = text[index];
      if (character === '"') {
        index++;
        return true;
      }
      if (character < " ") return false;
      if (character !== "\\") continue;
      const escape = text[++index];
      if (escapes.has(escape)) continue;
      if (escape !== "u") return false;
      for (let count = 0; count < 4; count++) {
        if (!hex.test(text[++index])) return false;
      }
    }
    return false;
  }

  function number() {
    if (text[index] === "-") index++;
    if (!digit(text[index])) return false;
    if (text[index] === "0") index++;
    else while (digit(text[index])) index++;
    if (text[index] === ".") {
      index++;
      if (!digit(text[index])) return false;
      while (digit(text[index])) index++;
    }
    if (text[index] === "e" || text[index] === "E") {
      index++;
      if (text[index] === "+" || text[index] === "-") index++;
      if (!digit(text[index])) return false;
      while (digit(text[index])) index++;
    }
    return true;
  }

  function literal(expected) {
    if (!expected) return false;
    for (const character of expected) {
      if (text[index] !== character) return false;
      index++;
    }
    return true;
  }

  function close() {
    index++;
    frames.pop();
    state = states[frames.at(-1)].next;
  }

  while (true) {
    skipSpace.lastIndex = index;
    skipSpace.exec(text);
    index = skipSpace.lastIndex;
    const character = text[index];
    if (state === "end") return index;
    if ((character === "]" && ["first-array-value", "array-delimiter"].includes(state)) ||
        (character === "}" && ["first-key", "object-delimiter"].includes(state))) {
      close();
    } else if (state === "first-key" || state === "key") {
      if (character !== '"' || !string()) return index;
      state = "colon";
    } else if (state === "colon") {
      if (character !== ":") return index;
      index++;
      state = "value";
    } else if (state === "array-delimiter" || state === "object-delimiter") {
      if (character !== ",") return index;
      index++;
      state = state === "array-delimiter" ? "value" : "key";
    } else if (character === "{" || character === "[") {
      const type = character === "{" ? "object" : "array";
      frames.push(type);
      index++;
      state = states[type].start;
    } else {
      const valid = character === '"' ? string()
        : character === "-" || digit(character) ? number() : literal(literals[character]);
      if (!valid) return index;
      state = states[frames.at(-1)].next;
    }
  }
}

function jsonSyntaxLocation(text) {
  const json = text.replace(/^\uFEFF/, "");
  const preceding = json.slice(0, invalidIndex(json)).split(/\r\n|[\r\n]/);
  return { line: preceding.length, column: preceding.at(-1).length + 1 };
}

module.exports = { jsonSyntaxLocation };
