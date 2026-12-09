"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const { comparePath, inside } = require("./skill-paths");
const { escapedMarkdown, inlineCodeLookup } = require("./skill-markdown-code");
const { inlineLinks, destinationAt } = require("./skill-markdown-links");
const { advanceColumn, indentation, wrappedDestinationLine, commentLayout } = require("./skill-markdown-blocks");
const { markdownWithoutComments, yamlWithoutComments } = require("./skill-reference-comments");
const { readYaml } = require("./skill-yaml");

// Markdown destinations use the containing document. Instruction paths beginning with a
// bundled folder or the skill-directory variable use the skill's installation directory.
const markdownFile = name => /\.(?:md|markdown)$/i.test(name);
const slashWords = /^(?:scripts|references|assets)(?:\/[\p{Ll}\p{Lo}\p{M}]+)+$/u;
const instructionVerb = /(?:^|[.!?:;>,–—-]|\b(?:and|or|then|please|to|can|should|must))\s*(?:read|run|open|use|load|see|consult|include|execute|source|check|refer to)(?:\s+(?:the|a|this|file|script|guide|document|in|at|from)){0,4}\s*:?\s*$/i;
const indentedCode = /^(?: {4}|\t)/;
const fenceMarker = /^ {0,3}(`{3,}|~{3,})/;
const yamlKey = /^(?:[ \t]*-[ \t]+)?[ \t]*(?:(['"])[\w.-]+\1|[\w.-]+)[ \t]*:(?:[ \t]+|$)/;

// Track fences for prose classification, including containers. Reference
// extraction below keeps its existing handling of code examples.
function fencedRows(lines, frontmatterEnd) {
  const prefix = / {0,3}(?:(>)[ \t]?|(?:[-+*]|\d{1,9}[.)]) {1,4}(?! ))/y;
  const quote = /^ {0,3}>[ \t]?/;
  let fence;
  return lines.map((line, i) => {
    if (i <= frontmatterEnd) return false;
    if (fence) {
      let content = line;
      for (const container of fence.containers) {
        const leading = container === ">" ? quote.exec(content)?.[0] : container;
        if (!leading || !content.startsWith(leading)) {
          if (!content.trim() && container !== ">") return true;
          content = undefined;
          break;
        }
        content = content.slice(leading.length);
      }
      if (content !== undefined) {
        const marker = fenceMarker.exec(content);
        if (marker?.[1].startsWith(fence.marker) && !content.slice(marker[0].length).trim()) fence = undefined;
        return true;
      }
      fence = undefined;
    }
    const containers = [];
    prefix.lastIndex = 0;
    let container, offset = 0;
    while ((container = prefix.exec(line))) {
      containers.push(container[1] || " ".repeat(container[0].length));
      offset = prefix.lastIndex;
    }
    const content = line.slice(offset);
    const marker = fenceMarker.exec(content);
    if (!marker || (marker[1][0] === "`" && content.slice(marker[0].length).includes("`"))) return false;
    fence = { marker: marker[1], containers };
    return true;
  });
}

function indentationAfterQuote(line, start, prefix, column = 0) {
  let origin = column;
  for (const char of prefix) {
    origin = column + 1;
    column = advanceColumn(column, char);
  }
  // A tab immediately after the marker supplies one separator column and
  // leaves its remaining columns as indentation in the quote.
  return { ...indentation(line, start + prefix.length, column), origin };
}

function thematicBreakSuffix(line) {
  let offset = line.length - 1;
  while (line[offset] === " " || line[offset] === "\t") offset--;
  const marker = line[offset];
  if (marker !== "-" && marker !== "*" && marker !== "_") return;

  // A break needs three of the same marker. Save the rightmost valid start
  // so each list marker can check its remaining suffix in constant time.
  let count = 0, lastStart = -1;
  for (; offset >= 0; offset--) {
    const char = line[offset];
    if (char === marker) {
      if (++count === 3) lastStart = offset;
    } else if (char !== " " && char !== "\t") break;
  }
  if (lastStart !== -1) return { marker, first: offset + 1, lastStart };
}

// Track list content columns and the tail of the current paragraph solely for
// unmarked word pairs. The existing tokenizer still owns links and code examples.
function markdownProseRows(lines, frontmatterEnd, fenced, listParagraphs, commentRows) {
  const items = [];
  const quotePrefix = /^(?: {0,3}>[ \t]?)+/;
  const listMarker = /^(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)/;
  const blockBoundary = /^(?:#{1,6}(?:[ \t]|$)|=+[ \t]*$|\[[^\]]+\]:)/;
  let prior = "", quoteDepth = 0, listFence, emptyItem, htmlComment;
  return lines.map((line, i) => {
    if (i <= frontmatterEnd) return;
    const quote = quotePrefix.exec(line)?.[0] ?? "";
    const depth = quote.match(/>/g)?.length ?? 0;
    const leading = indentationAfterQuote(line, 0, quote);
    const quoteColumn = leading.origin;
    const indent = leading.column - quoteColumn;
    let start = leading.end, column = leading.column;
    let content = line.slice(start);
    const thematicBreak = thematicBreakSuffix(line);
    const atBoundary = () => (thematicBreak && line[start] === thematicBreak.marker &&
      start >= thematicBreak.first && start <= thematicBreak.lastStart) || blockBoundary.test(content);
    let marker = listMarker.exec(content)?.[0];
    let boundary = atBoundary() || (prior && depth === quoteDepth && /^-[ \t]*$/.test(content));
    const lazyQuote = depth < quoteDepth && prior && content && !marker && !boundary && !fenced[i] && !fenceMarker.test(content);
    if (depth !== quoteDepth && !lazyQuote) {
      items.length = 0;
      prior = "";
      listFence = undefined;
      emptyItem = false;
      quoteDepth = depth;
    }
    if (listFence && (!content || indent >= listFence.column)) {
      const close = fenceMarker.exec(content)?.[1];
      if (close?.startsWith(listFence.marker) && indent - listFence.column < 4 &&
          !content.slice(close.length).trim()) listFence = undefined;
      fenced[i] = true;
      return;
    }
    listFence = undefined;
    if (htmlComment !== undefined) {
      if (commentRows[i].kept >= htmlComment) {
        if (content.includes("-->")) htmlComment = undefined;
        return;
      }
      htmlComment = undefined;
    }
    if (!content && emptyItem) items.pop();
    emptyItem = false;
    if (!content || (fenced[i] && fenced[i - 1])) {
      prior = "";
      return;
    }

    let previousItem;
    if (!prior || marker || boundary || fenced[i]) {
      while (items.length && indent < items.at(-1).column) previousItem = items.pop();
    }
    // A newly opened ordered list can interrupt prose only at number 1.
    if (marker?.length > 1 && prior && parseInt(marker, 10) !== 1 &&
        !(previousItem?.indent === indent && previousItem.type === marker.at(-1))) marker = undefined;
    let relative = indent - (items.at(-1)?.column ?? 0);
    while (marker && !boundary && relative < 4) {
      const markerColumn = column + marker.length;
      const padding = indentation(line, start + marker.length, markerColumn);
      const width = padding.column - markerColumn;
      const itemColumn = width > 4 || width === 0 ? markerColumn + 1 : padding.column;
      items.push({ column: itemColumn - quoteColumn, indent: column - quoteColumn, type: marker.at(-1) });
      relative = padding.column - itemColumn;
      column = padding.column;
      start = padding.end;
      content = line.slice(start);
      prior = "";
      const innerQuote = relative < 4 && quotePrefix.exec(content)?.[0];
      if (innerQuote) {
        quoteDepth += innerQuote.match(/>/g).length;
        const next = indentationAfterQuote(line, start, innerQuote, column);
        relative = next.column - next.origin;
        column = next.column;
        start = next.end;
        content = line.slice(start);
      }
      emptyItem = !content;
      marker = listMarker.exec(content)?.[0];
      boundary = atBoundary();
    }
    const fence = items.length && relative < 4 && fenceMarker.exec(content)?.[1];
    if (fence && (fence[0] !== "`" || !content.slice(fence.length).includes("`"))) {
      fenced[i] = true;
      listFence = { column: items.at(-1)?.column ?? 0, marker: fence };
    }
    if (items.length && (relative < 4 || prior)) listParagraphs.add(i);
    if (!fenced[i] && commentRows?.[i].blockStart >= 0) {
      if (!content.includes("-->")) htmlComment = commentRows[i].depth;
      prior = "";
      return;
    }
    if (!content || fenced[i] || (relative >= 4 && !prior)) {
      prior = "";
      return;
    }
    const sameParagraph = relative >= 4 || !boundary;
    const row = { start, prior: sameParagraph ? prior : "" };
    prior = sameParagraph ? (prior + " " + content.trimEnd().slice(-100)).slice(-100) : "";
    return row;
  });
}

// The Markdown tokenizer already consumes inline links and the supported link
// tags. Keep paths it finds in other tags and reference-link labels marked too.
function markdownMarks(lines, frontmatterEnd, fenced, sourceLines) {
  const visible = lines.map((line, i) => (i <= frontmatterEnd || fenced[i]) ? " ".repeat(line.length) : line);
  const text = visible.join("\n");
  const tags = text.matchAll(/<\/?[a-z][\w:-]*(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi);
  let tag = tags.next().value;
  const labelKey = label => label.trim().replace(/\s+/g, " ").toLowerCase();
  const definitions = new Set();
  for (let i = 0; i < visible.length; i++) {
    const definition = /^ {0,3}\[([^\]]+)\]:\s*(.*)$/.exec(visible[i]);
    const next = visible[i + 1] ?? "";
    if (definition && (definition[2] || (/^\s*\S+$/.test(next) && wrappedDestinationLine(sourceLines[i + 1])))) definitions.add(labelKey(definition[1]));
  }
  let offset = 0;
  return i => {
    const line = visible[i];
    const start = offset;
    offset += line.length + 1;
    if (fenced[i]) return () => true;
    const links = definitions.size ? [...line.matchAll(/\[([^\[\]]+)\](?:\[([^\[\]]*)\])?/g)]
      .filter(link => !escapedMarkdown(line, link.index) && definitions.has(labelKey(link[2] || link[1]))) : [];
    let linkIndex = 0;
    return column => {
      const at = start + column;
      while (tag && tag.index + tag[0].length <= at) tag = tags.next().value;
      while (links[linkIndex] && links[linkIndex].index + links[linkIndex][0].length <= column) linkIndex++;
      return (tag && tag.index <= at) || links[linkIndex]?.index <= column;
    };
  };
}

// Use the existing YAML reader to identify scalar values and their owning rows.
// Source columns distinguish actual text from mapping keys, quotes and comments.
function yamlTextRows(text, lines, resetAtBlank = false) {
  const { value, positions } = readYaml(text, 1, true);
  const starts = new Map();
  function visit(node) {
    for (const [key, line] of Object.entries(positions.get(node))) {
      const child = node[key];
      starts.set(line - 1, child);
      const flow = Array.isArray(child) && positions.get(child)?.every(row => row === line);
      if (!flow && child && typeof child === "object" && positions.has(child)) visit(child);
    }
  }
  visit(value);

  let active;
  return lines.map((line, i) => {
    let start = line.search(/\S/);
    if (start < 0) {
      if (resetAtBlank && active) active.prior = "";
      return;
    }
    if (starts.has(i)) {
      const scalar = starts.get(i);
      const field = yamlKey.exec(line);
      const item = /^[ \t]*-[ \t]+/.exec(line);
      const indent = field && item ? item[0].length : start;
      start = (field || item)?.[0].length ?? start;
      const tail = line.slice(start);
      const block = /^[|>][+-]?(?:\s+#.*)?\s*$/.test(tail);
      const quote = /^["']/.test(tail) ? tail[0] : "";
      active = typeof scalar === "string" ? { scalar: scalar.trim(), indent, block, quote, prior: "" } : undefined;
      if (Array.isArray(scalar) && tail.startsWith("[")) {
        const end = tail.lastIndexOf("]");
        return Array.from(tail.slice(1, end).matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'/g), match => ({
          scalar: (match[1] ?? match[2]).trim(), start: start + match.index + 2,
          end: start + match.index + match[0].length, prior: "",
        }));
      }
      if (block) return;
      if (quote) start++;
    } else if (!active || start <= active.indent) {
      if (line[start] !== "#") active = undefined;
      return;
    }
    if (!active) return;
    const { scalar, block, quote, prior } = active;
    const tail = line.slice(start);
    const stop = quote === '"' ? /^(?:[^"\\]|\\.)*(")/.exec(tail)
      : quote === "'" ? /^(?:[^']|'')*(')/.exec(tail) : null;
    const comment = !block && !quote && /(?:^|[ \t])#/.exec(tail);
    const end = stop ? start + stop[0].length - 1 : comment ? start + comment.index : line.length;
    if (stop) active = undefined;
    else if (end > start) active.prior = (prior + line.slice(start, end).trimEnd() + " ").slice(-100);
    return [{ scalar, start, end, prior }];
  });
}

function instructionBefore(line, column, start, prior = "") {
  const before = line.slice(Math.max(start, column - 100), column);
  return instructionVerb.test(before) || (prior !== "" && instructionVerb.test((prior + " " + before).slice(-100)));
}

function referencesIn(file, bundleFolders, knownMarkdown = null) {
  const refs = new Map();
  const yaml = file.rel === "agents/openai.yaml";
  if (!yaml && !markdownFile(file.rel)) return refs.values();
  const entryDocument = yaml || file.rel === "SKILL.md";
  const variable = "${CLAUDE_SKILL_DIR}/";
  let fence = "";
  let shell = false;
  const sourceLines = file.text.split(/\r?\n/);
  const guide = file.rel === "SKILL.md";
  const frontmatterEnd = guide && /^\uFEFF?---$/.test(sourceLines[0])
    ? sourceLines.findIndex((line, i) => i > 0 && /^---[ \t]*$/.test(line)) : -1;
  const frontmatterLines = frontmatterEnd > 0 ? sourceLines.slice(1, frontmatterEnd) : [];
  const frontmatterRows = frontmatterLines.length ? yamlTextRows(frontmatterLines.join("\n"), frontmatterLines, true) : [];
  const textRows = yaml ? yamlTextRows(file.text, sourceLines) : null;
  const fenced = yaml ? null : fencedRows(sourceLines, frontmatterEnd);
  const listParagraphs = new Set();
  const commentRows = yaml ? null : commentLayout(sourceLines, frontmatterEnd);
  const proseRows = yaml ? null : markdownProseRows(sourceLines, frontmatterEnd, fenced, listParagraphs, commentRows);
  const isIndentedCode = i => !yaml && indentedCode.test(sourceLines[i]) && !listParagraphs.has(i);
  const lines = yaml ? yamlWithoutComments(sourceLines)
    : markdownWithoutComments(sourceLines, frontmatterEnd, fenced, isIndentedCode, commentRows);
  if (frontmatterLines.length) {
    const visible = yamlWithoutComments(frontmatterLines);
    for (let n = 0; n < visible.length; n++) lines[n + 1] = visible[n];
  }
  const inCode = inlineCodeLookup(lines);
  const labelCode = inlineCodeLookup(lines);
  const marksForLine = guide ? markdownMarks(lines, frontmatterEnd, fenced, sourceLines) : null;
  let definitionRow = -1;
  let resumeLine = -1, resumeColumn = 0;
  for (let i = 0; i < lines.length; i++) {
    const marked = marksForLine?.(i);
    if (i < resumeLine) continue;
    const continuation = i === resumeLine;
    const line = lines[i];
    const delimiter = !continuation && !yaml && line.match(fenceMarker);
    if (delimiter) {
      if (!fence) {
        fence = delimiter[1];
        shell = /^\s*(?:bash|sh|shell|zsh|fish|console)\s*$/i.test(line.slice(delimiter[0].length));
      } else if (delimiter[1].startsWith(fence)) fence = "";
      continue;
    }
    if (fence && !shell) continue;

    const frontmatter = i > 0 && i < frontmatterEnd;
    const guideProse = guide && !fence && !indentedCode.test(line);
    const fieldStart = frontmatter ? yamlKey.exec(line)?.[0].length ?? 0 : 0;
    const proseStart = frontmatter && /^["']/.test(line.slice(fieldStart)) ? fieldStart + 1 : fieldStart;
    const proseRow = !fence && proseRows?.[i];
    const rows = textRows?.[i];
    let rowIndex = 0;
    function add(raw, kind, { instruction, mention, proseInstruction, literalPunctuation } = {}) {
      const link = kind !== "text";
      let value = raw.trim();
      const spelling = link ? value : value.replace(/[.,;:!?]+$/, "");
      if (!link) value = spelling.replace(/:\d+(?::\d+)?$/, "");
      if (!value || value.startsWith("#")) return;
      const scheme = /^[a-z][a-z\d+.-]*:/i.test(value);
      if (scheme && !/^file:/i.test(value) && !path.win32.isAbsolute(value)) return;
      try { value = decodeURIComponent(value.split(/[?#]/)[0]); } catch { /* Verify the literal spelling. */ }
      const anchored = value.startsWith(variable);
      const target = anchored ? value.slice(variable.length) : value;
      if (!target || (!literalPunctuation && /[<>{}*]/.test(target)) || /\.\.\.|(?:^|\/)path\/to(?:\/|$)/.test(target) || target === "URL") return;
      const absolute = /^(?:~(?:\/|$)|\/|file:)/i.test(target) || path.win32.isAbsolute(target);
      const bundled = bundleFolders.has(target.split("/")[0]);
      const conventional = entryDocument && /^(?:\.\/)?(?:scripts|references|assets)\/.+/.test(target);
      // A named guide already in this skill is a direct pointer even without a link or a verb.
      const namedGuide = mention && guideProse && knownMarkdown?.has(target);
      const explicit = anchored || target.startsWith("./") || bundled || conventional || namedGuide;
      // Filenames mentioned as examples or source-tree conventions do not direct the
      // reader to open them. Ambiguous file operands in instructions still get reviewed.
      const fileLike = /(?:^|\/)[^./\s][^/]*\.[a-z\d]{1,12}$/i.test(target);
      const operand = instruction && (absolute ? !target.endsWith("/") : fileLike);
      if (!link && !(explicit && !target.endsWith("/")) && !operand) return;
      const base = yaml || anchored || (!link && bundled) ? "." : path.posix.dirname(file.rel);
      const tryRoot = !link && !absolute && base !== "." && target.startsWith("./");
      const wordPair = proseInstruction !== undefined && slashWords.test(spelling);
      const certain = (conventional && !wordPair) || (entryDocument && kind === "markdown");
      const parts = target.replace(/^(?:\.\/)+/, "").split("/");
      const bundlePath = parts.length > 1 && (bundleFolders.has(parts[0]) || ["scripts", "references", "assets"].includes(parts[0]));
      const leavesSkill = !absolute && path.posix.join(base, target).startsWith("../");
      const reviewable = wordPair ? proseInstruction
        : kind === "markdown" || kind === "html" || anchored || bundlePath || leavesSkill;
      const ref = { value, target, base, absolute, tryRoot, certain, reviewable, wordPair, kind, line: i + 1 };
      const identity = JSON.stringify([ref.line, base, target]);
      const prior = refs.get(identity);
      if (!prior || ref.certain || (!prior.certain && ref.reviewable && !prior.reviewable)) refs.set(identity, ref);
    }

    // Consume a whole link (including its label and title) once. Recognize balanced
    // parentheses in unquoted destinations, and spaces in angle-bracket destinations.
    function linkKind(column, syntax = "markdown") {
      const indented = !continuation && isIndentedCode(i);
      return fence || indented || escapedMarkdown(line, column) || inCode(i, column) ? "example" : syntax;
    }
    const definition = !continuation && !yaml && line.match(/^ {0,3}\[[^\]]+\]:[ \t]*/);
    if (definition || i === definitionRow) {
      const start = definition ? definition[0].length : line.search(/\S/);
      const dest = start < 0 ? null : destinationAt(line, start);
      if (dest && (definition || /^\s*(?:"[^"]*"|'[^']*'|\([^()]*\))?\s*$/.test(line.slice(dest.end)))) {
        add(dest.value, definition ? linkKind(line.indexOf("[")) : "markdown", dest);
        continue;
      }
      if (definition) {
        if (start === line.length && i + 1 < lines.length && wrappedDestinationLine(sourceLines[i + 1]) &&
            linkKind(line.indexOf("[")) === "markdown") definitionRow = i + 1;
        continue;
      }
    }
    const { openings, targets } = inlineLinks(lines, i, column => labelCode(i, column), continuation ? resumeColumn : 0);
    const token = /`([^`]+)`|(\[)|(?:^|[\s'"(=])((?:\$\{CLAUDE_SKILL_DIR\}\/|\.\.?\/|\/|[\p{L}\p{M}\p{N}_@+.~-]+\/)[^\s'"`\])]+|[\p{L}\p{M}\p{N}_@+~-]+(?:\.[\p{L}\p{M}\p{N}_@+-]+)+)|<(img|a)\b((?:"[^"]*"|'[^']*'|[^'"<>])*)>/giu;
    let match;
    if (continuation) token.lastIndex = resumeColumn;
    const firstWord = line.search(/\S/);
    while ((match = token.exec(line))) {
      const prefix = line.slice(Math.max(0, match.index - 100), match.index);
      const instruction = yaml || match.index <= firstWord || instructionVerb.test(prefix);
      if (match[4] !== undefined) {
        if (fence) continue;
        const wanted = match[4].toLowerCase() === "img" ? "src" : "href";
        const attributes = /\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g;
        for (const attr of match[5].matchAll(attributes)) {
          if (attr[1].toLowerCase() === wanted) add(attr[2] || attr[3] || attr[4] || "", linkKind(match.index, "html"));
        }
      } else if (match[2] !== undefined) {
        const link = openings.get(match.index);
        if (!link) continue;
        if (!fence) {
          const kind = linkKind(match.index);
          for (let n = link.first; n < link.end; n++) add(targets[n].value, kind, targets[n]);
        }
        const { dest } = link;
        if (dest.lastLine === i) token.lastIndex = dest.after;
        else {
          resumeLine = dest.lastLine;
          resumeColumn = dest.after;
          break;
        }
      } else if (match[1] !== undefined) {
        // A closing tick from a multiline span can precede another inline span.
        if (inCode(i, match.index) !== "opening") {
          token.lastIndex = match.index + 1;
          continue;
        }
        // A code span can contain either a single path (including spaces) or a command.
        const span = match[1];
        if (guideProse && knownMarkdown?.has(span)) {
          add(span, "text", { instruction, mention: true });
          continue;
        }
        const words = Array.from(span.matchAll(/"([^"]+)"|'([^']+)'|([^\s]+)/g), w => w[1] || w[2] || w[3]);
        const first = words[0] || "";
        const isCommand = words.length > 1 && (!first.includes("/") || /\.[\w-]+$/.test(first) ||
          words.some(word => /^--?\w/.test(word)) || !/\.[\w-]+$/.test(span));
        if (isCommand) {
          for (let w = 0; w < words.length; w++) {
            if (["--output", "--output-dir", "-o"].includes(words[w - 1])) continue;
            if (!words[w].startsWith("-") && words[w].includes("/")) add(words[w], "text", { instruction });
          }
        } else add(span, "text", { instruction });
      } else if (!/(?:^|\s)(?:--output(?:-dir)?|-o)\s*=?\s*$/.test(prefix)) {
        const raw = match[3];
        const column = token.lastIndex - raw.length;
        const inline = (frontmatter || guideProse || proseRow || rows) && inCode(i, column);
        let proseInstruction;
        if (!inline && frontmatter) {
          const value = frontmatterRows[i - 1]?.[0];
          const prior = value && column >= value.start && token.lastIndex <= value.end ? value.prior : "";
          proseInstruction = instructionBefore(line, match.index, proseStart, prior);
        } else if (!inline && guide && proseRow && !marked(column)) {
          proseInstruction = instructionBefore(line, match.index, proseRow.start, proseRow.prior);
        }
        while (rows?.[rowIndex]?.end < token.lastIndex) rowIndex++;
        const row = rows?.[rowIndex];
        if (!inline && row && row.scalar !== raw && column >= row.start) {
          const before = line.slice(Math.max(row.start, match.index - 100), match.index);
          proseInstruction = instructionVerb.test(before) || instructionVerb.test((row.prior + before).slice(-100));
        }
        add(raw, "text", { instruction, mention: guideProse && !inline, proseInstruction });
      }
    }
  }
  return refs.values();
}

function referenceInspector(skillDir) {
  // Cache only directory entries. Each segment must match case, even on a volume
  // where asking the OS for a wrong-case path would succeed.
  const directories = new Map();
  const unknown = { state: "unknown" };
  const missing = { state: "missing" };
  function entries(dir) {
    if (!directories.has(dir)) {
      try { directories.set(dir, new Map(fs.readdirSync(dir, { withFileTypes: true }).map(entry => [entry.name, entry]))); }
      catch { directories.set(dir, null); }
    }
    return directories.get(dir);
  }
  const bundleFolders = new Set();
  for (const entry of entries(skillDir)?.values() || []) {
    if (entry.isDirectory() || entry.isSymbolicLink()) bundleFolders.add(entry.name);
  }
  function inspectTarget(ref) {
    let start = path.resolve(skillDir, ref.base);
    let target = ref.target;
    if (ref.absolute) {
      if (target.startsWith("~/")) target = path.join(os.homedir(), target.slice(2));
      if (!path.isAbsolute(target) || !inside(skillDir, target)) return unknown;
      target = path.relative(skillDir, target).split(path.sep).join("/");
      start = skillDir;
    }
    if (!inside(skillDir, path.resolve(start, target))) return unknown;
    let parts = target.split("/");
    let links = 0;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part || part === ".") continue;
      if (part === "..") {
        start = path.dirname(start);
        if (!inside(skillDir, start)) return unknown;
        continue;
      }
      const names = entries(start);
      if (!names) return unknown;
      const entry = names.get(part);
      if (!entry) return missing;
      const current = path.join(start, part);
      if (entry.isSymbolicLink()) {
        if (++links > 40) return unknown;
        let link;
        try { link = fs.readlinkSync(current); } catch { return unknown; }
        if (!inside(skillDir, path.resolve(start, link))) return unknown;
        if (path.isAbsolute(link)) { link = path.relative(skillDir, link); start = skillDir; }
        parts = [...link.split(path.sep), ...parts.slice(i + 1)];
        i = -1;
      } else {
        if (i + 1 < parts.length && !entry.isDirectory()) return missing;
        if (!entry.isFile() && !entry.isDirectory()) return unknown;
        if (i + 1 < parts.length && part === ".git") return unknown;
        start = current;
      }
    }
    return { state: "present", relative: path.relative(skillDir, start).split(path.sep).join("/") };
  }
  function inspect(ref) {
    const result = inspectTarget(ref);
    // A refused or unreadable target is still uncertain, even in ordinary wording.
    if (ref.wordPair && result.state === "unknown") ref.reviewable = true;
    return result;
  }
  return { bundleFolders, inspect };
}

function needsContents(text) {
  const lines = text.split(/\r?\n/, 102);
  if (lines.length <= 100 || (lines.length === 101 && lines[100] === "")) return false;
  const label = /^(?:contents|table of contents|toc|on this page|in this file):?$/i;
  let fence = "";
  for (let i = 0; i < 30; i++) {
    const line = lines[i];
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (delimiter) {
      if (!fence) fence = delimiter[1];
      else if (delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = "";
      continue;
    }
    if (fence) continue;
    const atx = /^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    const bold = /^ {0,3}(\*\*|__)(.+?)\1:?[ \t]*$/.exec(line);
    if (atx && label.test(atx[1]) || bold && label.test(bold[2])) return false;
    if (i < 29 && label.test(line.trim()) && /^ {0,3}(?:=+|-+)[ \t]*$/.test(lines[i + 1])) return false;
  }
  return true;
}

function indirectReferences(links) {
  const direct = links.get("SKILL.md") || new Set();
  const reachable = new Set(["SKILL.md", ...direct]);
  // Set iteration visits newly added destinations once, even in a cycle.
  for (const file of reachable) {
    for (const target of links.get(file) || []) reachable.add(target);
  }
  return [...reachable].filter(file => file !== "SKILL.md" && !direct.has(file)).sort(comparePath);
}

module.exports = { markdownFile, referencesIn, referenceInspector, needsContents, indirectReferences };
