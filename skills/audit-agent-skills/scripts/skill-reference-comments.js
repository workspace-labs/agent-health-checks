"use strict";

const { escapedMarkdown, codeSpanIndex, inlineCodeLookup } = require("./skill-markdown-code");

const { inlineLinks } = require("./skill-markdown-links");

// A # starts a YAML comment at a token boundary outside quoted and block
// scalars. Preserve the source before it so references keep their locations.
function yamlWithoutComments(lines) {
  let quote = "", block, flowDepth = 0;
  return lines.map(line => {
    const indent = line.search(/\S/);
    if (indent < 0) return line;
    if (block) {
      if (indent > block.parent && indent >= (block.width ?? 0)) {
        block.width ??= indent;
        return line;
      }
      block = undefined;
    }
    // Only scalar-opening quotes have YAML quoting semantics. An apostrophe
    // in an ordinary plain value (for example, "writer's") is literal.
    let canQuote = !quote;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (quote) {
        if (char === "\\" && quote === '"') i++;
        else if (char === quote) {
          if (quote === "'" && line[i + 1] === "'") i++;
          else quote = "";
        }
      } else if (char === "#" && (!i || /\s/.test(line[i - 1]))) {
        line = line.slice(0, i);
        break;
      } else if (canQuote && (char === "'" || char === '"')) {
        quote = char;
        canQuote = false;
      } else if (!/\s/.test(char)) {
        if (canQuote && (char === "[" || char === "{")) flowDepth++;
        else if (flowDepth && (char === "]" || char === "}")) flowDepth--;
        canQuote = (flowDepth > 0 && "[{,".includes(char)) ||
          ((char === ":" || (char === "-" && canQuote)) && /\s/.test(line[i + 1] || ""));
      }
    }
    if (!quote) {
      const header = /^( *)(?:-( +))?(?:(?:[\w.-]+|"[^"]+"|'[^']+')\s*:\s*)?[|>]([1-9][+-]?|[+-][1-9]?|)\s*$/.exec(line);
      if (header) {
        const keyInItem = header[2] && !/^\s*-\s+[|>]/.test(line);
        const parent = header[1].length + (keyInItem ? 1 + header[2].length : 0);
        const width = header[3].match(/[1-9]/);
        block = { parent, width: width ? parent + Number(width[0]) : undefined };
      }
    }
    return line;
  });
}

// Preserve columns in partially hidden lines. Code examples can show comment
// delimiters literally. Inside a real comment, only its terminator matters.
function markdownWithoutComments(lines, frontmatterEnd, fenced, isIndentedCode, layout) {
  if (!layout) return lines.slice();
  const { starts, ends } = codeSpanIndex(lines);
  const labelCode = inlineCodeLookup(lines);
  let inComment = false, blockDepth, codeEnd = 0;
  return lines.map((line, i) => {
    if (i <= frontmatterEnd) return line;
    const row = layout[i];
    if (blockDepth !== undefined && row.kept < blockDepth) {
      inComment = false;
      blockDepth = undefined;
    }
    if (!inComment && (fenced[i] || isIndentedCode(i))) return line;
    const tokens = /<!--|<\/?[a-z][\w:-]*(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>|\]\(|`+/gi;
    let destinations;
    tokens.lastIndex = Math.max(0, codeEnd - starts[i]);
    let visible = "", after = 0;
    for (;;) {
      let start = 0;
      if (!inComment) {
        const token = tokens.exec(line);
        if (!token) break;
        start = token.index;
        if (token[0] === "](") {
          if (!destinations) {
            destinations = new Map();
            const { openings } = inlineLinks(lines, i, column => labelCode(i, column));
            for (const link of openings.values()) destinations.set(link.afterLabel, link.dest);
          }
          const dest = destinations.get(tokens.lastIndex);
          if (dest) {
            codeEnd = starts[dest.lastLine] + dest.after;
            tokens.lastIndex = codeEnd - starts[i];
          }
          continue;
        }
        if (token[0][0] === "`") {
          const end = ends.get(starts[i] + start);
          if (end !== undefined) {
            codeEnd = end;
            tokens.lastIndex = end - starts[i];
          }
          continue;
        }
        if (token[0] !== "<!--" || escapedMarkdown(line, start)) continue;
        if (start === row.blockStart) blockDepth = row.depth;
        else if (row.lastClose < start + 4 && !row.laterClose) continue;
      }
      const close = line.indexOf("-->", inComment ? 0 : start + 4);
      const end = close < 0 ? line.length : close + 3;
      visible += line.slice(after, start) + " ".repeat(end - start);
      after = end;
      inComment = close < 0;
      if (inComment) break;
      blockDepth = undefined;
      tokens.lastIndex = end;
    }
    return visible + line.slice(after);
  });
}

module.exports = { markdownWithoutComments, yamlWithoutComments };
