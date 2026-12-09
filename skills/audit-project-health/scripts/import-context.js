"use strict";

const { createImportGuards } = require("./import-guards");

const LINE_BREAK = /[\r\n\u2028\u2029]/;
const TERNARY_HEAD_AFTER = new Set(["(", "{", ";", ",", ":", "=", "=>", "return"]);

function skipTrivia(source, index) {
  while (index < source.length) {
    if (/\s/.test(source[index])) index++;
    else if (source.startsWith("/*", index)) {
      const end = source.indexOf("*/", index + 2);
      if (end < 0) return source.length;
      index = end + 2;
    } else if (source.startsWith("//", index)) {
      while (index < source.length && !LINE_BREAK.test(source[index])) index++;
    } else break;
  }
  return index;
}

function nextOffset(offsets, start, fallback) {
  let first = 0;
  let last = offsets.length;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    if (offsets[middle] < start) first = middle + 1;
    else last = middle;
  }
  return offsets[first] ?? fallback;
}

function createImportTrivia(source, timeExpired) {
  // A candidate can start within an ambiguous comment. Index possible comment
  // endings once so candidates on the same line never rescan the comment body.
  let commentEnds;
  const whitespace = /\s+/y;
  const resolved = new Map();

  function indexCommentEnds() {
    const line = [];
    const block = [];
    let count = 0;
    for (const match of source.matchAll(/\*\/|[\r\n\u2028\u2029]/g)) {
      if (++count % 1000 === 0 && timeExpired()) return { line: [], block: [] };
      if (match[0] === "*/") block.push(match.index + 2);
      else line.push(match.index);
    }
    return { line, block };
  }

  // The guards use the same (source, offset) interface as the lexer.
  return function skipImportTrivia(_source, index) {
    let visited;
    while (index < source.length) {
      const cached = resolved.get(index);
      if (cached !== undefined) { index = cached; break; }
      let end;
      if (source.startsWith("/*", index)) {
        commentEnds ??= indexCommentEnds();
        end = nextOffset(commentEnds.block, index + 4, source.length);
      } else if (source.startsWith("//", index)) {
        commentEnds ??= indexCommentEnds();
        end = nextOffset(commentEnds.line, index + 2, source.length);
      } else if (/\s/.test(source[index])) {
        whitespace.lastIndex = index;
        whitespace.exec(source);
        end = whitespace.lastIndex;
      } else break;
      (visited ??= []).push(index);
      if (visited.length % 1000 === 0 && timeExpired()) return source.length;
      index = end;
    }
    if (visited) for (const start of visited) resolved.set(start, index);
    return index;
  };
}

function startsTypeOnlyDeclaration(source, index, word, importTrivia) {
  const modifier = importTrivia(source, index);
  if (!source.startsWith("type", modifier) || /[\p{ID_Continue}$\u200c\u200d]/u.test(source[modifier + 4] || "")) return false;
  const clause = importTrivia(source, modifier + 4);
  if (source[clause] === "{" || source[clause] === "*") return true;
  // `import type from "…"` imports a value named type.
  return word === "import" && /[\p{ID_Start}$_]/u.test(source[clause] || "") &&
    !/^from\b/.test(source.slice(clause, clause + 5));
}

// Track executable import words and recognize JSX boundaries for source rules.
// This dependency-free reader supplies lexical evidence.
function executableImportWordStarts(text, filename = "", {
  onGuardToken, onRegexStart, markup, timeExpired, typeOnlyImports, importTrivia = skipTrivia,
} = {}) {
  const source = String(text || "");
  // Plain TypeScript permits angle-bracket type assertions, but not JSX.
  const allowMarkup = !/\.[cm]?ts$/i.test(filename);
  const jsxName = /[\p{ID_Start}$_][\p{ID_Continue}$.:\-\u200c\u200d]*/uy;
  const starts = new Set();
  const prefixWords = new Set([
    "await", "break", "case", "continue", "delete", "do", "else", "in", "instanceof", "new",
    "of", "return", "throw", "typeof", "void", "yield",
  ]);
  let i = 0;
  let nextTimeCheck = 0;

  function rememberMarkup(start) {
    const last = markup.at(-1);
    if (last?.end === start) last.end = i;
    else markup.push({ start, end: i });
  }

  function nameAt(index) {
    jsxName.lastIndex = index;
    return jsxName.exec(source)?.[0] || "";
  }

  function openElement() {
    const nameStart = skipTrivia(source, i + 1);
    const name = nameAt(nameStart);
    const end = nameStart + name.length;
    if (name ? !/[\s/<>]/.test(source[end] || "") : source[end] !== ">") return false;
    contexts.push({ jsx: "tag", name, start: i });
    i = end;
    return true;
  }

  // An unclosed or ambiguous element is insufficient evidence for suppressing
  // a finding. Restore every candidate in the uncertain suffix in one pass.
  function keepUncertain(from) {
    const outer = contexts.find(frame => frame.jsx);
    const recover = outer ? Math.min(outer.start, from) : from;
    if (markup) {
      while (markup.at(-1)?.end > recover) {
        if (markup.at(-1).start < recover) { markup.at(-1).end = recover; break; }
        markup.pop();
      }
      return starts;
    }
    const words = /\b(?:import|from|require)\b/g;
    words.lastIndex = recover;
    let word;
    let count = 0;
    while ((word = words.exec(source))) {
      if (++count % 1000 === 0 && timeExpired?.()) return null;
      starts.add(word.index);
    }
    return starts;
  }

  function quoted(quote) {
    i++;
    while (i < source.length) {
      if (source[i] === "\\") {
        i += source[i + 1] === "\r" && source[i + 2] === "\n" ? 3 : 2;
        continue;
      }
      if (source[i] === "\n" || source[i] === "\r") return false;
      if (source[i++] === quote) return true;
    }
    return false;
  }

  function regex() {
    let inClass = false;
    i++;
    while (i < source.length) {
      if (LINE_BREAK.test(source[i])) return false;
      if (source[i] === "\\") {
        if (LINE_BREAK.test(source[i + 1])) return false;
        i += 2;
        continue;
      }
      const char = source[i++];
      if (char === "[") inClass = true;
      else if (char === "]") inClass = false;
      else if (char === "/" && !inClass) {
        while (/[a-z]/i.test(source[i] || "")) i++;
        return source[i] !== "'" && source[i] !== '"';
      }
    }
    return false;
  }

  function codeContext(interpolation = false) {
    return {
      interpolation, regex: true, statement: !interpolation, previous: "",
      control: false, callable: null, classBody: null, body: null,
      parens: [], braces: [], ternaries: 0,
    };
  }

  function readMarkup(context, char, next) {
    if (char === "{") {
      i++;
      contexts.push(codeContext(true));
    } else if (context.jsx === "text") {
      if (char !== "<") { i++; return true; }
      if (next !== "/") {
        return openElement();
      }
      const nameStart = skipTrivia(source, i + 2);
      const closing = nameAt(nameStart);
      i = skipTrivia(source, nameStart + closing.length);
      if (closing !== context.name || source[i] !== ">") return false;
      contexts.pop();
      i++;
    } else if (char === ">") {
      context.jsx = "text";
      i++;
    } else if (char === "/" && next === ">") {
      contexts.pop();
      i += 2;
    } else if (char === "'" || char === '"') {
      // JSX attribute quotes have no JavaScript backslash escapes.
      const end = source.indexOf(char, i + 1);
      if (end < 0) return false;
      i = end + 1;
    } else if (/\s/.test(char) || (char === "/" && (next === "/" || next === "*"))) {
      i = skipTrivia(source, i);
    } else if (char === "=" && context.attribute) {
      context.attribute = false;
      i++;
    } else {
      const attribute = nameAt(i);
      // A constrained TSX generic can start just like a tag with attributes.
      if (!attribute || attribute === "extends") return false;
      context.attribute = true;
      i += attribute.length;
    }
    return true;
  }

  // Explicit contexts also bound stack usage for deeply nested untrusted templates.
  const contexts = [codeContext()];
  while (i < source.length) {
    if (timeExpired && i >= nextTimeCheck) {
      if (timeExpired()) return null;
      nextTimeCheck = i + 8192;
    }
    const context = contexts[contexts.length - 1];
    const char = source[i];
    const next = source[i + 1];
    if (context.jsx) {
      const start = i;
      if (!readMarkup(context, char, next)) return keepUncertain(i);
      if (markup && char !== "{") rememberMarkup(start);
      continue;
    }
    if (context.template) {
      if (char === "\\") i += 2;
      else if (char === "`") { i++; contexts.pop(); }
      else if (char === "$" && next === "{") { i += 2; contexts.push(codeContext(true)); }
      else i++;
      continue;
    }
    if (/\s/.test(char)) {
      if (LINE_BREAK.test(char)) context.newline = true;
      i++;
      continue;
    }
    if ((char === "/" && next === "/") || (i === 0 && char === "#" && next === "!")) {
      i += 2;
      while (i < source.length && !LINE_BREAK.test(source[i])) i++;
      continue;
    }
    if (char === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (LINE_BREAK.test(source[i])) context.newline = true;
        i++;
      }
      i = Math.min(source.length, i + 2);
      continue;
    }
    if (char !== "{") context.body = null;
    const newline = context.newline;
    context.newline = false;
    const start = i;
    if (allowMarkup && char === "<" && (context.regex || newline) && openElement()) {
      // A line break can start a standalone JSX expression or continue a comparison.
      if (!context.regex) return keepUncertain(start);
      if (markup) rememberMarkup(start);
      context.regex = context.statement = false;
      context.previous = "value";
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      if (char === "`") { contexts.push({ template: true, start: i++ }); }
      else if (!quoted(char)) return keepUncertain(start);
      context.regex = context.statement = false;
      context.previous = "value";
      continue;
    }
    if (char === "/" && context.regex) {
      // Contextual keywords can also be identifiers. A TypeScript postfix !
      // ends a value. In either case this slash could divide a real import.
      if (/^(await|yield|of|async|postfix!)$/.test(context.previous) || !regex()) {
        return keepUncertain(start);
      }
      onRegexStart?.(start);
      context.regex = context.statement = false;
      context.previous = "value";
      continue;
    }
    if (/[A-Za-z_$]/.test(char)) {
      const start = i++;
      while (/[A-Za-z0-9_$]/.test(source[i] || "")) i++;
      const word = source.slice(start, i);
      if (word === "from" || word === "import" || word === "require") starts.add(start);
      const property = context.previous === ".";
      if (typeOnlyImports && !property && !context.interpolation) {
        const declaration = context.typeOnlyDeclaration;
        const sameLevel = declaration && declaration.braces === context.braces.length &&
          declaration.parens === context.parens.length;
        if (sameLevel && (word === "from" || (word === "require" && declaration.importEquals))) {
          const argument = source[importTrivia(source, i)];
          if (word === "from" ? argument === "'" || argument === '"' : argument === "(") {
            typeOnlyImports.add(start);
            context.typeOnlyDeclaration = null;
          }
        }
        if (word === "import" || word === "export") {
          context.typeOnlyDeclaration = startsTypeOnlyDeclaration(source, i, word, importTrivia)
            ? { braces: context.braces.length, parens: context.parens.length, importEquals: word === "import" }
            : null;
        }
      }
      if (onGuardToken && !property) onGuardToken(word, start);
      const newHeader = !property && /^(if|while|for|with|switch|catch)$/.test(word);
      const optionalHeader = word === "catch" || word === "with";
      const nextToken = newHeader && optionalHeader ? source[skipTrivia(source, i)] : "";
      if (newHeader && (!optionalHeader || nextToken === "(")) context.control = true;
      if (!property && word === "function") context.callable = { expression: !context.statement };
      if (!property && (word === "class" || (context.statement && /^(interface|enum|namespace|module)$/.test(word)))) {
        context.classBody = { expression: !context.statement };
      }
      context.statement = !property && (/^(else|do|try|finally|export)$/.test(word)
        || (word === "catch" && nextToken === "{")
        || (context.statement && /^(export|default|async|declare|abstract)$/.test(word)));
      context.regex = !property && (prefixWords.has(word) || context.statement);
      context.previous = word;
      continue;
    }
    if (/[0-9]/.test(char)) {
      i++;
      while (/[A-Za-z0-9_.]/.test(source[i] || "")) i++;
      context.regex = context.statement = false;
      context.previous = "value";
      continue;
    }
    const possiblePostfix = char === "!" && !context.regex;
    if (onGuardToken) {
      const assignment = char === "=" && next !== "=" && next !== ">" && !/[=!<>]/.test(source[i - 1] || "");
      if (assignment || "(,;:".includes(char)) onGuardToken(char, start);
      if (char === "=" && next === ">") onGuardToken("=>", start);
    }
    if (char === "(") {
      context.parens.push({ control: context.control, callable: context.callable });
      context.control = false;
      context.callable = null;
      context.regex = true;
      context.statement = false;
    } else if (char === ")") {
      const header = context.parens.pop();
      context.regex = context.statement = Boolean(header && header.control);
      context.body = header && (header.callable || (header.control ? { expression: false } : null));
    } else if (char === "{") {
      if (onGuardToken) onGuardToken(char, start);
      // A statement/function body permits a following regex; object literals and
      // function/arrow/class expressions finish a value, so a following / divides.
      const body = context.classBody || context.body;
      const block = body || context.statement || context.previous === ")";
      context.braces.push({ expression: body ? body.expression : !block || !context.statement });
      context.classBody = context.body = null;
      context.regex = true;
      context.statement = Boolean(block);
    } else if (char === "}") {
      if (context.interpolation && !context.braces.length) { i++; contexts.pop(); continue; }
      if (onGuardToken) onGuardToken(char, start);
      const body = context.braces.pop();
      context.regex = context.statement = Boolean(body && !body.expression);
    } else if (char === "=" && next === ">") {
      i++;
      context.body = { expression: true };
      context.regex = true;
      context.statement = false;
    } else if (char === ";") {
      context.typeOnlyDeclaration = null;
      context.regex = context.statement = true;
    } else if (char === "]" || char === "." || (char === "?" && next === ".")) {
      if (char === "?") i++;
      context.regex = context.statement = false;
    } else if ((char === "+" || char === "-") && next === char) {
      i++; // Prefix/postfix ++ and -- preserve whether a value is still expected.
      context.statement = false;
    } else {
      const conditional = char === ":" && context.ternaries > 0;
      if (char === "?") context.ternaries++;
      if (conditional) context.ternaries--;
      context.regex = /[\/[,:=!?&|+\-*%^~<>]/.test(char);
      context.statement = char === ":" && !conditional
        && Boolean(context.braces.length && !context.braces[context.braces.length - 1].expression);
    }
    if (possiblePostfix) context.previous = "postfix!";
    else context.previous = char === "?" && next === "." ? "." : char;
    i++;
  }

  const unclosed = contexts.find(frame => frame.jsx || frame.template);
  return unclosed ? keepUncertain(unclosed.start) : starts;
}

// Decode literal escapes without evaluating project text. Invalid escapes and
// interpolated templates cannot prove that a particular file is missing.
const escapePattern = /\\(?:\r\n|[\r\n\u2028\u2029]|x([\da-fA-F]{2})|u([\da-fA-F]{4})|u\{([\da-fA-F]+)\}|([0-3][0-7]{0,2}|[4-7][0-7]?)|([^xu]))/y;
const simpleEscapes = new Map(Object.entries({ b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" }));

function readLiteral(source, opening, call, timeExpired) {
  const quote = source[opening];
  if (quote !== '"' && quote !== "'" && !(call && quote === "`")) return null;
  let segment = opening + 1;
  let spec = "";
  let nextTimeCheck = segment + 8192;
  for (let i = segment; i < source.length; i++) {
    if (timeExpired && i >= nextTimeCheck) {
      if (timeExpired()) return null;
      nextTimeCheck = i + 8192;
    }
    if (source[i] === quote) {
      spec += source.slice(segment, i);
      return { spec, end: i + 1 };
    }
    if (quote === "`" && source.startsWith("${", i)) return null;
    if (quote !== "`" && (source[i] === "\n" || source[i] === "\r")) return null;
    if (source[i] !== "\\" && !(quote === "`" && source[i] === "\r")) continue;
    spec += source.slice(segment, i);
    if (source[i] === "\r") {
      // Template literals normalize CR and CRLF to LF.
      spec += "\n";
      if (source[i + 1] === "\n") i++;
    } else {
      escapePattern.lastIndex = i;
      const escape = escapePattern.exec(source);
      if (!escape) return null;
      const [, hex, unicode, braced, octal, simple] = escape;
      if (hex || unicode || braced) {
        const point = parseInt(hex || unicode || braced, 16);
        if (point > 0x10ffff) return null;
        spec += String.fromCodePoint(point);
      } else if (octal) {
        if (quote === "`" && octal !== "0") return null;
        spec += String.fromCharCode(parseInt(octal, 8));
      } else if (simple) {
        spec += simpleEscapes.get(simple) ?? simple;
      }
      i = escapePattern.lastIndex - 1;
    }
    segment = i + 1;
  }
  return null;
}

// The prefix stops before the literal so a template expression can still contain
// a separate executable import. The step 2 reader decides which words are code.
function* relativeImportLiterals(source, filename, timeExpired) {
  const prefix = /\b(?:from\s*(?=["'])|require\s*(?:\.\s*resolve\s*)?\(|import\s*(?:\(|(?=["'])))/g;
  let stopped = false;
  const expired = () => stopped ||= Boolean(timeExpired?.());
  const skipImportTrivia = createImportTrivia(source, expired);
  const readImportLiteral = (text, opening, call) => readLiteral(text, opening, call, timeExpired && expired);
  let candidate = 0;
  let starts;
  let guards;
  const typeOnlyImports = /\.[cm]?tsx?$/i.test(filename) && source.includes("type") ? new Set() : undefined;
  for (const match of source.matchAll(prefix)) {
    if (stopped || (candidate++ % 1000 === 0 && expired())) return;
    if (!starts) {
      const words = [];
      const braces = [];
      const blockEnds = new Map();
      const tryGuard = source.includes("try");
      const existsGuard = source.includes("existsSync");
      const requireBinding = source.includes("createRequire");
      const ternaryHeads = existsGuard ? new Set([0]) : new Set();
      const guardToken = tryGuard || existsGuard || requireBinding ? (word, index) => {
        if ((tryGuard && word === "try") || (existsGuard && word === "if") || (requireBinding && word === "require")) {
          words.push({ word, index });
        }
        if (existsGuard && word === "{") braces.push(index);
        if (existsGuard && word === "}" && braces.length) blockEnds.set(braces.pop(), index);
        if (existsGuard && TERNARY_HEAD_AFTER.has(word)) ternaryHeads.add(index + word.length);
      } : undefined;
      starts = executableImportWordStarts(source, filename, {
        onGuardToken: guardToken, timeExpired: timeExpired && expired, typeOnlyImports, importTrivia: skipImportTrivia,
      });
      if (!starts || stopped) return;
      if (words.length || ternaryHeads.size) {
        guards = createImportGuards(source, words, blockEnds, ternaryHeads, skipImportTrivia, readImportLiteral, timeExpired && expired);
        if (stopped) return;
      }
    }
    if (!starts.has(match.index)) continue;
    const call = match[0].endsWith("(");
    const opening = skipImportTrivia(source, match.index + match[0].length);
    if (![".", "\\"].includes(source[opening + 1])) continue;
    const literal = readImportLiteral(source, opening, call);
    if (!literal || !/^(?:\.{1,2}$|\.{1,2}\/)/.test(literal.spec)) continue;
    // Only a complete literal argument names a path. A comma can introduce
    // import attributes or require.resolve options after that argument.
    const callEnd = call ? skipImportTrivia(source, literal.end) : -1;
    if (call && ![",", ")"].includes(source[callEnd])) continue;
    const load = { index: match.index, spec: literal.spec, spelling: source.slice(opening + 1, literal.end - 1) };
    if (typeOnlyImports?.has(match.index) || (call && match[0].startsWith("require") && match[0].includes("."))) {
      load.referenceOnly = true;
    }
    if (call && guards?.isOptional(match.index, literal.spec, callEnd)) load.optional = true;
    if (guards?.reanchored && match[0].startsWith("require")) load.reanchored = true;
    if (stopped) return;
    yield load;
  }
}

const JSX_VALUE_MARKER = "\u0001";

function maskJsxForCodeRules(source, filename, timeExpired, { excludeMarkupFromLength = false } = {}) {
  if (!/\.[jt]sx$/i.test(filename) || !source.includes("<")) return source;
  const markup = [];
  if (!executableImportWordStarts(source, filename, { markup, timeExpired })) return null;
  if (!markup.length) return source;

  const parts = [];
  const value = excludeMarkupFromLength ? JSX_VALUE_MARKER : "0";
  const padding = excludeMarkupFromLength ? "\0" : " ";
  let offset = 0;
  for (const { start, end } of markup) {
    if (timeExpired()) return null;
    // Preserve newlines and offsets. The value marker lets a slash after JSX
    // act as division in the source tokenizer.
    parts.push(source.slice(offset, start), value, source.slice(start + 1, end).replace(/[^\r\n\u2028\u2029]/g, padding));
    offset = end;
  }
  parts.push(source.slice(offset));
  return parts.join("");
}

module.exports = { executableImportWordStarts, relativeImportLiterals, maskJsxForCodeRules, JSX_VALUE_MARKER };
