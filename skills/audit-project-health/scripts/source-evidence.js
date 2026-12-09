"use strict";

const { JSX_VALUE_MARKER, executableImportWordStarts } = require("./import-context");

function isExplicitNodeCli(text) {
  return /^#![^\r\n]*\bnode(?:\s|$)/.test(String(text || ""));
}

function sourceTokens(text, filename, timeExpired, { onInert, onComment } = {}) {
  const source = String(text || "");
  const tokens = [];
  const interpolations = [];
  const controlParens = [];
  const braces = [];
  const brackets = [];
  let nextTimeCheck = 8192;
  let inTemplate = false;
  let templateStart = 0;
  const regexPrefixWords = new Set([
    "await", "case", "delete", "do", "else", "in", "instanceof", "new",
    "of", "return", "throw", "typeof", "void", "yield",
  ]);
  let canStartRegex = true;
  let regexStarts;

  for (let i = 0; i < source.length;) {
    if (i >= nextTimeCheck) {
      if (timeExpired()) return null;
      nextTimeCheck = i + 8192;
    }
    const char = source[i];
    const next = source[i + 1];

    if (inTemplate) {
      if (char === "\\") i += 2;
      else if (char === "`") {
        i++;
        onInert?.(templateStart, i);
        inTemplate = false;
        canStartRegex = false;
      } else if (char === "$" && next === "{") {
        onInert?.(templateStart, i);
        tokens.push({ value: "{", index: i });
        braces.push(tokens.length - 1);
        interpolations.push(0);
        i += 2;
        inTemplate = false;
        canStartRegex = true;
      } else i++;
      continue;
    }

    if (onInert && char === JSX_VALUE_MARKER) {
      // JSX supplies an expression value and contributes no literal code length.
      onInert(i, i + 1);
      i++;
      canStartRegex = false;
      continue;
    }
    if (/\s/.test(char) || (onInert && char === "\0")) { i++; continue; }

    if ((char === "/" && next === "/") || (i === 0 && char === "#" && next === "!")) {
      const start = i;
      i += 2;
      while (i < source.length && !/[\r\n\u2028\u2029]/.test(source[i])) i++;
      onInert?.(start, i);
      if (char === "/") onComment?.(start, i);
      continue;
    }
    if (char === "/" && next === "*") {
      const start = i;
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i = Math.min(source.length, i + 2);
      onInert?.(start, i);
      onComment?.(start, i);
      continue;
    }
    if (char === "`") {
      templateStart = i;
      tokens.push({ value: char, index: i++ });
      inTemplate = true;
      continue;
    }
    if (char === "'" || char === '"') {
      const start = i;
      const quote = char;
      i++;
      while (i < source.length) {
        if (source[i] === "\\") { i += 2; continue; }
        if (source[i] === quote) { i++; break; }
        i++;
      }
      onInert?.(start, i);
      tokens.push({ value: source.slice(start, i), index: start });
      canStartRegex = false;
      continue;
    }
    const previous = char === "/" ? tokens.at(-1) : undefined;
    const contextualSlash = !canStartRegex && (previous?.value === "}" || previous?.endsControl);
    if (contextualSlash && !regexStarts) {
      // A statement block may start a regex next, while an expression body can
      // be divided. Reuse the import reader's statement context only as needed.
      regexStarts = new Set();
      const parsed = executableImportWordStarts(source, filename, {
        onRegexStart: start => regexStarts.add(start),
        timeExpired,
      });
      if (!parsed || timeExpired()) return null;
    }
    if (char === "/" && (canStartRegex || (contextualSlash && regexStarts.has(i)))) {
      const start = i;
      tokens.push({ value: "/", index: i });
      let inClass = false;
      i++;
      while (i < source.length && !/[\r\n\u2028\u2029]/.test(source[i])) {
        if (source[i] === "\\") { i += 2; continue; }
        if (source[i] === "[") inClass = true;
        else if (source[i] === "]") inClass = false;
        else if (source[i] === "/" && !inClass) { i++; break; }
        i++;
      }
      while (/[a-z]/i.test(source[i] || "")) i++;
      onInert?.(start, i);
      canStartRegex = false;
      continue;
    }
    if (/[A-Za-z_$]/.test(char)) {
      const start = i;
      i++;
      while (/[A-Za-z0-9_$]/.test(source[i] || "")) i++;
      const word = source.slice(start, i);
      tokens.push({ value: word, index: start });
      canStartRegex = regexPrefixWords.has(word);
      continue;
    }
    if (/[0-9]/.test(char)) {
      const start = i++;
      while (/[A-Za-z0-9_.]/.test(source[i] || "")) i++;
      tokens.push({ value: source.slice(start, i), index: start });
      canStartRegex = false;
      continue;
    }

    if (interpolations.length) {
      const top = interpolations.length - 1;
      if (char === "{") interpolations[top]++;
      else if (char === "}") {
        if (interpolations[top]) interpolations[top]--;
        else {
          interpolations.pop();
          inTemplate = true;
          templateStart = i + 1;
        }
      }
    }
    const value = source.startsWith("===", i) ? "===" : source.startsWith("==", i) ? "==" : char;
    if (value === "(") {
      const previous = tokens.at(-1);
      const control = /^(?:if|for|while|with)$/.test(previous?.value) && tokens.at(-2)?.value !== ".";
      const token = { value, index: i, expressionStart: canStartRegex || previous?.endsControl };
      controlParens.push({ control, token, position: tokens.length });
      tokens.push(token);
    } else if (value === ")") {
      const opening = controlParens.pop();
      if (opening) opening.token.close = tokens.length;
      tokens.push({ value, index: i, endsControl: opening?.control, open: opening?.position });
    } else {
      if (value === "{") braces.push(tokens.length);
      if (value === "[") brackets.push(tokens.length);
      const open = value === "}" ? braces.pop() : value === "]" ? brackets.pop() : undefined;
      if (open !== undefined) tokens[open].close = tokens.length;
      tokens.push({ value, index: i, open });
    }
    canStartRegex = /[({[,:;=!?&|+\-*%^~<>]/.test(char);
    i += value.length;
  }
  if (inTemplate) onInert?.(templateStart, source.length);
  return tokens;
}

function bundleSourceEvidence(source, filename, timeExpired, mayHaveWebpack) {
  const parts = [];
  let offset = 0;
  const tokens = sourceTokens(source, filename, timeExpired, {
    onInert(start, end) {
      parts.push(source.slice(offset, start), source.slice(start, end).replace(/[^\r\n\u2028\u2029]/g, "\0"));
      offset = end;
    },
  });
  if (!tokens || timeExpired()) return null;
  const members = mayHaveWebpack ? lexicalMembers(tokens, source, filename, timeExpired) : null;
  if (mayHaveWebpack && !members) return null;
  parts.push(source.slice(offset));
  return { code: parts.join(""), webpack: Boolean(members?.webpack) };
}

const electronRules = new Map([
  ["nodeIntegration", ["true", "electron-node-integration", "nodeIntegration is enabled in an Electron renderer.", "Untrusted renderer content may gain direct Node.js access.", "Disable nodeIntegration and expose a narrow context-isolated preload API."]],
  ["contextIsolation", ["false", "electron-context-isolation", "Electron context isolation is disabled.", "Page scripts may interfere with privileged preload state.", "Enable contextIsolation and keep the bridge narrowly scoped."]],
  ["webSecurity", ["false", "electron-web-security", "Electron web security is disabled.", "The renderer loses important browser-origin protections.", "Restore webSecurity unless a narrowly documented exception is essential."]],
  ["sandbox", ["false", "electron-sandbox-disabled", "The Electron renderer sandbox is explicitly disabled.", "A renderer compromise may have a larger impact.", "Enable the sandbox when compatible, or document and verify the required exception."]],
]);

function optionName(value) {
  return value && (value[0] === '"' || value[0] === "'") ? value.slice(1, -1) : value;
}

// Intern static property paths. A reference to config.window identifies that
// particular object, without making config itself a window settings object.
// Identities avoid building increasingly long strings in nested object literals.
function windowSandboxIndex(tokens, timeExpired) {
  const root = {};
  const objects = [];
  const candidates = new Map();
  const preferences = new Set();
  const value = i => tokens[i]?.value;
  const identifier = name => name && /^[A-Za-z_$]/.test(name);
  const quoted = token => token && (token[0] === "'" || token[0] === '"');

  function member(parent, key) {
    if (!parent || !key) return null;
    parent.children ??= new Map();
    if (!parent.children.has(key)) parent.children.set(key, {});
    const object = parent.children.get(key);
    if (key === "webPreferences") preferences.add(object);
    return object;
  }
  function pathEndingAt(i) {
    const parts = [];
    while (i >= 0) {
      if (value(i) === "]" && quoted(value(i - 1)) && value(i - 2) === "[") {
        parts.push(optionName(value(i - 1)));
        i -= 3;
      } else if (identifier(value(i))) {
        parts.push(value(i));
        if (value(i - 1) !== ".") {
          let object = root;
          for (let n = parts.length - 1; n >= 0; n--) object = member(object, parts[n]);
          return object;
        }
        i -= 2;
      } else break;
    }
    return null;
  }
  function pathStartingAt(i) {
    if (!identifier(value(i))) return null;
    let object = member(root, value(i++));
    while (i < tokens.length) {
      if (value(i) === "." && identifier(value(i + 1))) {
        object = member(object, value(i + 1));
        i += 2;
      } else if (value(i) === "[" && quoted(value(i + 1)) && value(i + 2) === "]") {
        object = member(object, optionName(value(i + 1)));
        i += 3;
      } else break;
    }
    return object;
  }
  for (let i = 0; i < tokens.length; i++) {
    if (i > 0 && i % 8192 === 0 && timeExpired()) break;
    const current = value(i);
    const previous = value(i - 1);
    const next = value(i + 1);
    if (current === "{") {
      let object;
      if (previous === "=") object = pathEndingAt(i - 2);
      if (previous === ":") object = member(objects.at(-1), optionName(value(i - 2)));
      objects.push(object || {});
    } else if (current === "}") objects.pop();
    const key = optionName(current);
    const property = next === ":" && (previous === "{" || previous === ",");
    const dotted = previous === "." && next === "=";
    const bracket = previous === "[" && next === "]" && value(i + 2) === "=";
    if (!(property || dotted || bracket)) continue;
    const rhs = i + (bracket ? 3 : 2);
    if (key === "webPreferences") {
      const reference = pathStartingAt(rhs);
      if (reference) preferences.add(reference);
    } else if (key === "sandbox" && value(rhs) === "false") {
      const owner = property ? objects.at(-1) : pathEndingAt(i - 2);
      if (owner && !candidates.has(owner)) candidates.set(owner, tokens[i].index);
    }
  }
  for (const [object, index] of candidates) if (preferences.has(object)) return index;
}

const globalEvalReceivers = new Set(["window", "globalThis", "self", "global"]);

const memberStarts = new Set(["{", "}", ",", ";", "*", "async", "static", "get", "set",
  "abstract", "declare", "public", "private", "protected", "override"]);
const objectStarts = new Set(["=", "(", "[", ",", "?", "return"]);
const lineBreak = /[\r\n\u2028\u2029]/;
const variableKeywords = new Set(["const", "let", "var"]);
const parameterModifiers = new Set(["public", "private", "protected", "readonly", "override"]);
const identifier = /^[A-Za-z_$][\w$]*$/;

function importBindsFunction(tokens, index, timeExpired) {
  const value = i => tokens[i]?.value;
  // TypeScript's type-only imports create no runtime binding. A default
  // import whose local name is "type" can still have named imports after it.
  if (value(index) === "type" && ![",", "from", "="].includes(value(index + 1))) return false;
  if (value(index) === "Function") return true;
  if (value(index + 1) === ",") index += 2;
  if (value(index) === "*") return value(index + 1) === "as" && value(index + 2) === "Function";
  if (value(index) !== "{") return false;
  const end = tokens[index].close;
  let specifiers = 0;
  for (let i = index + 1; i < end;) {
    if (++specifiers % 128 === 0 && timeExpired()) break;
    const typeOnly = value(i) === "type" && value(i + 1) !== "as" &&
      value(i + 1) !== "," && i + 1 < end;
    if (typeOnly) i++;
    const aliased = value(i + 1) === "as";
    if (!typeOnly && value(aliased ? i + 2 : i) === "Function") return true;
    i += aliased ? 3 : 1;
    if (value(i++) !== ",") break;
  }
  return false;
}

function typeArgumentEnd(tokens, start, end, timeExpired, cache) {
  if (cache.has(start)) return cache.get(start);
  const starts = [start];
  for (let i = start + 1; i < end; i++) {
    if ((i - start) % 128 === 0 && timeExpired()) return start;
    const { value, close } = tokens[i];
    if (close !== undefined && close < end) { i = close; continue; }
    if (value === "<") starts.push(i);
    else if (value === ">" && tokens[i - 1]?.value !== "=") {
      const open = starts.pop();
      const next = tokens[i + 1]?.value;
      const accepted = next === undefined || ["(", ")", "[", "]", ",", ";", "}", ".", "`"].includes(next);
      cache.set(open, accepted ? i : open);
      if (!starts.length) return cache.get(start);
    } else if ((value === "=" && tokens[i + 1]?.value !== ">") ||
        [";", ")", "]", "}", "+", "-", "%"].includes(value)) break;
  }
  for (const open of starts) cache.set(open, open);
  return start;
}

// Walk binding positions in a declaration, parameter list or pattern. Type
// annotations and initializers can refer to Function without binding it.
function listBindsFunction(tokens, start, end, kind, typed, timeExpired, newlineBefore, annotations) {
  const value = i => tokens[i]?.value;
  const lists = [{ start, end, kind }];
  const typeArguments = typed ? new Map() : null;
  let steps = 0;
  while (lists.length) {
    const list = lists.pop();
    for (let i = list.start; i < list.end;) {
      if (steps++ % 128 === 0 && timeExpired()) return false;
      if (value(i) === ",") { i++; continue; }
      if (typed && list.kind === "parameters") {
        while (parameterModifiers.has(value(i)) && identifier.test(value(i + 1) || "")) i++;
      }
      const rest = value(i) === "." && value(i + 1) === "." && value(i + 2) === ".";
      if (rest) i += 3;
      if (list.kind === "object") {
        const keyEnd = value(i) === "[" ? tokens[i].close : i;
        if (value(keyEnd + 1) === ":") i = keyEnd + 2;
      }
      const target = value(i);
      if (target === "Function") return true;
      if (target === "{" || (target === "[" && list.kind !== "object")) {
        const close = tokens[i].close;
        if (close === undefined || close >= list.end) break;
        lists.push({ start: i + 1, end: close, kind: target === "{" ? "object" : "array" });
        i = close + 1;
      } else if (identifier.test(target || "")) i++;
      else break;

      if (typed && (value(i) === "?" || value(i) === "!")) i++;
      let annotation = typed && value(i) === ":" ? i + 1 : 0;
      let initializer = false;
      let angles = 0;
      if (annotation) i++;
      for (; i < list.end; i++) {
        if (steps++ % 128 === 0 && timeExpired()) return false;
        const token = tokens[i];
        const current = token.value;
        if (annotation && current === "<") angles++;
        else if (annotation && current === ">" && value(i - 1) !== "=" && angles) angles--;
        else if (!angles && current === ",") break;
        else if (!angles && current === "=" && value(i + 1) !== ">") {
          if (annotation) annotations.set(annotation, i);
          annotation = 0;
          initializer = true;
        } else if (!angles && list.kind === "variables" && (
          [";", "}", ")"].includes(current) || (!initializer && (current === "in" || current === "of")) ||
          (identifier.test(current) && !["as", "satisfies", "instanceof"].includes(current) && newlineBefore(i) &&
            (identifier.test(value(i - 1) || "") || /^(?:[\d"'`]|[)\]}])/.test(value(i - 1) || "")))
        )) break;
        if (token.close !== undefined && token.close < list.end) i = token.close;
        else if (typeArguments && !annotation && current === "<" && identifier.test(value(i - 1) || "")) {
          i = typeArgumentEnd(tokens, i, list.end, timeExpired, typeArguments);
        }
      }
      if (annotation) annotations.set(annotation, i);
      if (value(i) !== ",") break;
      i++;
    }
  }
  return false;
}

function parameterList(tokens, index, typed, memberBody, typeAlias, timeExpired) {
  const value = i => tokens[i]?.value;
  const close = tokens[index].close;
  if (close === undefined || close === index + 1) return false;
  let after = close + 1;
  if (!(value(after) === "{" || (typed && value(after) === ":") ||
      (value(after) === "=" && value(after + 1) === ">"))) return false;
  let head = index - 1;
  if (typed && value(head) === ">" && value(head - 1) !== "=") {
    let depth = 1;
    for (head--; head >= 0 && depth; head--) {
      if (head % 128 === 0 && timeExpired()) return false;
      if (value(head) === ";") return false;
      if (tokens[head].open !== undefined) { head = tokens[head].open; continue; }
      if (value(head) === ">" && value(head - 1) !== "=") depth++;
      if (value(head) === "<") depth--;
    }
    if (depth) return false;
  }
  if (value(head) === "catch") return value(after) === "{";
  const functionIndex = value(head) === "function" ? head : value(head - 1) === "*" ? head - 2 : head - 1;
  const functionHead = value(functionIndex) === "function";
  if (functionHead && value(functionIndex - 1) === "declare") return false;
  if (typeAlias) return false;
  const name = value(head) || "";
  const arrowHead = value(head - 1) !== "." && (
    name === "async" || (name === "default" && value(head - 1) === "export") || (tokens[index].expressionStart &&
      (head === index - 1 || !identifier.test(name) || ["return", "yield"].includes(name)))
  );
  const method = memberBody && (identifier.test(name) || /^(?:[\d"']|\])/.test(name)) && value(head - 1) !== ".";
  if (!functionHead && !arrowHead && !method) return false;
  if (typed && value(after) === ":") {
    // A return annotation can sit between the parameter list and the body.
    const typeStart = after + 1;
    for (after++; after < tokens.length; after++) {
      if (after % 128 === 0 && timeExpired()) return false;
      if (value(after) === "{" && (after === typeStart || ["|", "&"].includes(value(after - 1))) &&
          tokens[after].close !== undefined) {
        after = tokens[after].close;
        continue;
      }
      if (["{", "=", ";", "}", ")"].includes(value(after))) break;
      if (tokens[after].close !== undefined) after = tokens[after].close;
    }
  }
  if (value(after) === "=" && value(after + 1) === ">") return arrowHead;
  return (functionHead || method) && value(after) === "{";
}

function lexicalMembers(tokens, source, filename, timeExpired, canBindFunction = false) {
  const definitions = new Set();
  const debuggerMembers = new Set();
  let localSelf = false;
  let localFunction = false;
  const annotations = canBindFunction ? new Map() : null;
  let annotationEnd = 0;
  let webpack = false;
  const typed = /\.[cm]?tsx?$/i.test(filename);
  const braces = [];
  let groups = 0;
  let pendingBody;
  const value = i => tokens[i]?.value;
  const newlineBefore = i => Boolean(tokens[i - 1] &&
    lineBreak.test(source.slice(tokens[i - 1].index + tokens[i - 1].value.length, tokens[i].index)));

  for (let i = 0; i < tokens.length; i++) {
    if (i % 8192 === 0 && timeExpired()) return null;
    const current = value(i);
    const previous = value(i - 1);
    const next = value(i + 1);
    const property = previous === ".";
    // Ambient TypeScript declarations leave the runtime global in place.
    if (!property && previous !== "declare" && variableKeywords.has(current) && next === "self") localSelf = true;

    if (annotations?.has(i)) annotationEnd = Math.max(annotationEnd, annotations.get(i));
    if (canBindFunction && !localFunction && i >= annotationEnd && !["interface", "type"].includes(braces.at(-1)) &&
        !property && previous !== "#" && previous !== "declare") {
      if (variableKeywords.has(current)) {
        localFunction = listBindsFunction(tokens, i + 1, tokens.length, "variables", typed, timeExpired, newlineBefore, annotations);
      } else if (current === "import") {
        localFunction = importBindsFunction(tokens, i + 1, timeExpired);
      } else if (current === "function" || current === "class") {
        localFunction = value(next === "*" ? i + 2 : i + 1) === "Function";
      } else if (current === "Function" && next === "=" && value(i + 2) === ">") {
        localFunction = pendingBody?.kind !== "type";
      } else if (current === "(" && parameterList(tokens, i, typed, braces.at(-1), pendingBody?.kind === "type", timeExpired)) {
        localFunction = listBindsFunction(tokens, i + 1, tokens[i].close, "parameters", typed, timeExpired, newlineBefore, annotations);
      }
    }

    if (!property && (current === "class" && next !== ":" && next !== "(" ||
        typed && /^(?:interface|type)$/.test(current) && /^[A-Za-z_$]/.test(next || ""))) {
      pendingBody = { kind: current, depth: braces.length, groups, angles: 0, assigned: false };
    }
    const sameLevel = pendingBody && pendingBody.depth === braces.length && pendingBody.groups === groups;
    if (sameLevel) {
      if (current === "<") pendingBody.angles++;
      if (current === ">" && pendingBody.angles) pendingBody.angles--;
      if (current === "=" && !pendingBody.angles) pendingBody.assigned = true;
      if (current === ";" || current === "}") pendingBody = undefined;
    }
    if (current === "{") {
      const declaration = sameLevel && pendingBody && !pendingBody.angles &&
        (pendingBody.kind !== "type" || pendingBody.assigned);
      const object = objectStarts.has(previous) && (previous !== "return" || !newlineBefore(i));
      const memberObject = object || (previous === ":" && braces.at(-1));
      const parent = braces.at(-1);
      const memberKind = ["interface", "type"].includes(parent) ? parent : "object";
      braces.push(declaration ? pendingBody.kind : memberObject && memberKind);
      if (declaration) pendingBody = undefined;
    } else if (current === "}") braces.pop();
    if (current === "(" || current === "[") groups++;
    if (current === ")" || current === "]") groups--;

    if (current === "debugger" && braces.at(-1)) debuggerMembers.add(i);
    if (!["eval", "Function", "__webpack_require__"].includes(current) || next !== "(") continue;
    const functionName = previous === "function" || (previous === "*" && value(i - 2) === "function");
    const close = tokens[i + 1].close;
    const after = value(close + 1);
    const previousEndsValue = /^(?:[A-Za-z_$0-9"'`]|[)\]])/.test(previous || "");
    const startsMember = memberStarts.has(previous) || (braces.at(-1) && previousEndsValue && newlineBefore(i));
    const methodBody = startsMember && after === "{" && (braces.at(-1) || !newlineBefore(close + 1));
    const typeMember = typed && braces.at(-1) && startsMember && after === ":";
    if (functionName || methodBody || typeMember) definitions.add(i);
    if (current === "__webpack_require__" && !property && previous !== "#" && (functionName || !methodBody && !typeMember)) webpack = true;
  }
  return { definitions, debuggerMembers, localSelf, localFunction, webpack };
}

// Match token sequences so spaces and comments cannot turn source text into a guard.
const mainGuards = [
  "require . main === module",
  "module === require . main",
  "process . argv [ 1 ] === fileURLToPath ( import . meta . url )",
  "import . meta . url === pathToFileURL ( process . argv [ 1 ] ) . href",
  "import . meta . main",
].map(guard => guard.split(" "));
const mainGuardStarts = new Set(mainGuards.map(guard => guard[0]));

function executableEvidence(source, electron, timeExpired, filename = "") {
  const evidence = { debug: [], logs: [], todo: [], emptyCatch: [], dynamic: [], settings: new Map(), mainGuard: false };
  const { debug, logs, todo, emptyCatch, dynamic, settings } = evidence;
  const canHaveCatch = source.match(/catch\b/);
  if (timeExpired()) return null;
  const canHaveGuard = (source.includes("require") || source.includes("import")) && /main|meta/.test(source);
  if (!/debugger|console|TODO|FIXME|eval|Function/.test(source) && !canHaveGuard && !canHaveCatch &&
      !(electron && /nodeIntegration|contextIsolation|webSecurity|sandbox/.test(source))) return evidence;
  const markers = /\b(?:TODO|FIXME)\b/g;
  const onComment = /TODO|FIXME/.test(source) ? (start, end) => {
    const comment = source.slice(start, end);
    for (const match of comment.matchAll(markers)) todo.push(start + match.index);
  } : undefined;
  const tokens = sourceTokens(source, filename, timeExpired, { onComment });
  if (!tokens) return null;
  const context = /eval|Function|debugger/.test(source)
    ? lexicalMembers(tokens, source, filename, timeExpired, /\bFunction\b/.test(source)) : null;
  if (timeExpired()) return null;
  const value = i => tokens[i]?.value;
  // The tokenizer keeps the two punctuation marks in an optional chain separate.
  const afterOptionalChain = i => value(i) === "?" && value(i + 1) === "." ? i + 2 : i;
  const calledAt = i => value(afterOptionalChain(i)) === "(";
  function assignedReference(start, after) {
    if (value(start - 1) !== "=" || !/^[A-Za-z_$]/.test(value(start - 2) || "")) return false;
    const following = value(after);
    if (following === undefined || [";", ",", ")", "}", "]"].includes(following)) return true;
    // A following identifier on a new line can begin a statement through semicolon insertion.
    return /^[A-Za-z_$]/.test(following) && !["in", "instanceof"].includes(following) &&
      /[\n\r\u2028\u2029]/.test(source.slice(tokens[after - 1].index, tokens[after].index));
  }
  function evalEvidenceAt(i) {
    if (value(i - 1) === "." || value(i - 1) === "#" || context?.definitions.has(i) ||
        (value(i) === "self" && context?.localSelf)) return;
    let name = i;
    let after = i + 1;
    if (globalEvalReceivers.has(value(i))) {
      const property = value(after) === "." ? after + 1 : afterOptionalChain(after);
      if (value(property) === "[") {
        name = property + 1;
        const literal = value(name);
        // The tokenizer skips template text. Accept only the exact, interpolation-free key.
        if (literal !== '"eval"' && literal !== "'eval'" &&
            !(literal === "`" && source.startsWith("`eval`", tokens[name].index))) return;
        if (value(name + 1) !== "]") return;
        after = name + 2;
      } else {
        if (property === after || value(property) !== "eval") return;
        name = property;
        after = name + 1;
      }
    }
    const throughCall = value(after) === "." && value(after + 1) === "call" && calledAt(after + 2);
    // In fn(0, eval)(x) the second call invokes the function's return value.
    const groupedCall = value(i - 1) === "," && value(i - 2) === "0" && tokens[i - 3]?.expressionStart &&
      value(after) === ")" && calledAt(after + 1);
    if (calledAt(after) || throughCall || groupedCall || assignedReference(i, after)) return tokens[name].index;
  }
  for (let i = 0; i < tokens.length; i++) {
    if (i > 0 && i % 8192 === 0 && timeExpired()) return null;
    const { value: current, index } = tokens[i];
    const previous = value(i - 1);
    const next = value(i + 1);
    const bare = previous !== "." && previous !== "#";
    if (current === "debugger" && bare && !context?.debuggerMembers.has(i) &&
        (next === undefined || next === ";" || next === "}" ||
          (next !== ":" && lineBreak.test(source.slice(index + current.length, tokens[i + 1].index))))) debug.push(index);
    if (current === "console" && bare && next === "." && value(i + 2) === "log" && calledAt(i + 3)) logs.push(index);
    if (current === "catch" && previous === "}" && value(tokens[i - 1].open - 1) === "try") {
      const block = next === "(" ? tokens[i + 1].close + 1 : i + 1;
      // Preserve documented suppression: a comment inside the clause is evidence.
      if (value(block) === "{" && value(block + 1) === "}" &&
          !source.slice(tokens[block].index + 1, tokens[block + 1].index).trim()) emptyCatch.push(index);
    }
    if (current === "eval" || globalEvalReceivers.has(current)) {
      const found = evalEvidenceAt(i);
      if (found !== undefined) dynamic.push(found);
    }
    if (current === "Function" && next === "(" && !context?.definitions.has(i) && previous !== "#") {
      const receiver = value(i - 2);
      const globalMember = globalEvalReceivers.has(receiver) && value(i - 3) !== "." && value(i - 3) !== "#" &&
        !(receiver === "self" && context?.localSelf);
      if (bare ? !context?.localFunction : globalMember) {
        // Preserve the anchor for the existing direct constructor form.
        const start = previous === "new" ? i - 1 : !bare && value(i - 3) === "new" ? i - 3 : i;
        dynamic.push(tokens[start].index);
      }
    }
    if (bare && canHaveGuard && !evidence.mainGuard && mainGuardStarts.has(current) &&
        mainGuards.some(guard => guard.every((token, offset) => value(i + offset) === token))) evidence.mainGuard = true;
    if (!electron) continue;
    const key = optionName(current);
    const rule = electronRules.get(key);
    if (!rule) continue;
    const property = next === ":" && ["{", ","].includes(previous);
    const assigned = previous === "." && next === "=";
    const bracket = previous === "[" && next === "]" && value(i + 2) === "=";
    if (!(property || assigned || bracket) || value(i + (bracket ? 3 : 2)) !== rule[0]) continue;
    if (!settings.has(key)) settings.set(key, index);
  }
  if (settings.has("sandbox")) {
    const index = windowSandboxIndex(tokens, timeExpired);
    if (index === undefined) settings.delete("sandbox");
    else settings.set("sandbox", index);
  }
  return evidence;
}

module.exports = { isExplicitNodeCli, electronRules, executableEvidence, bundleSourceEvidence };
