"use strict";

function advanceColumn(column, char) {
  return column + (char === "\t" ? 4 - column % 4 : 1);
}

function indentation(line, start, column = 0, limit = Infinity) {
  let end = start;
  while (column < limit && (line[end] === " " || line[end] === "\t")) {
    column = advanceColumn(column, line[end++]);
  }
  return { end, column };
}

const htmlBlock = /^<(?:!--|\?|!\[CDATA\[|![A-Z]|\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|pre|script|search|section|style|summary|table|tbody|td|textarea|tfoot|th|thead|title|tr|track|ul)(?=[ \t/>]|$))/i;

function paragraphBoundary(content) {
  return /^(?:#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|(?:=+|-+)[ \t]*$)/.test(content) ||
    /^(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(content) || htmlBlock.test(content);
}

function wrappedDestinationLine(line) {
  const content = line.replace(/^ {0,3}/, "");
  return !paragraphBoundary(content) && !/^(?:>|[-+*][ \t]+\S|\d{1,9}[.)](?:[ \t]|$))/.test(content);
}

// Each quote on a block needs its marker on later lines. An item needs its
// content indentation, including after blank lines. A sibling opens a new item.
function commentLayout(lines, frontmatterEnd) {
  if (!lines.some(line => line.includes("<!--"))) return;
  const containers = [], quotes = [];
  const quote = / {0,3}>[ \t]?/y;
  const marker = / {0,3}(?:(>)[ \t]?|(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$))/y;
  let paragraph = 0, previousBoundary = true;
  const rows = lines.map((line, i) => {
    if (i <= frontmatterEnd) return;
    let offset = 0, column = 0, kept = 0, keptQuotes = 0;
    function consume(text) {
      offset += text.length;
      for (const ch of text) column = advanceColumn(column, ch);
    }
    for (const width of containers) {
      // A blank tail continues every remaining list up to the next quote.
      // Jump there even for a document with many nested items and blank lines.
      if (offset === line.length) {
        kept = quotes[keptQuotes] ?? containers.length;
        break;
      }
      if (width === ">") {
        quote.lastIndex = offset;
        const match = quote.exec(line);
        if (!match) break;
        consume(match[0]);
        keptQuotes++;
      } else {
        const limit = column + width;
        const pad = indentation(line, offset, column, limit);
        if (pad.column < limit && pad.end < line.length) break;
        offset = pad.end;
        column = pad.column;
      }
      kept++;
    }
    containers.length = kept;
    quotes.length = keptQuotes;
    for (;;) {
      marker.lastIndex = offset;
      const match = marker.exec(line);
      if (!match) break;
      const origin = column;
      consume(match[0]);
      if (match[1]) {
        quotes.push(containers.length);
        containers.push(">");
      } else {
        const pad = indentation(line, offset, column);
        const width = pad.column - column;
        // Five spaces after a marker leave an indented code example.
        const padding = width > 0 && width <= 4 ? width : 1;
        containers.push(column - origin + padding);
        if (width && width <= 4) { offset = pad.end; column = pad.column; }
        else if (width) consume(line[offset]);
      }
    }
    const pad = indentation(line, offset, column);
    const content = line.slice(pad.end);
    const atMargin = pad.column - column < 4;
    const boundary = !content || (atMargin && paragraphBoundary(content));
    if (previousBoundary || boundary || containers.length > kept) paragraph++;
    previousBoundary = boundary;
    return { kept, depth: containers.length, paragraph, blockStart: atMargin && content.startsWith("<!--") ? pad.end : -1 };
  });
  // An unmatched inline opening is literal. Index the last terminator in the
  // paragraph once so repeated openings never rescan the remaining document.
  let lastClose = -1;
  for (let i = lines.length - 1; i > frontmatterEnd; i--) {
    if (rows[i].paragraph !== rows[i + 1]?.paragraph) lastClose = -1;
    rows[i].laterClose = lastClose > i;
    rows[i].lastClose = lines[i].lastIndexOf("-->");
    if (rows[i].lastClose >= 0) lastClose = i;
  }
  return rows;
}

module.exports = { advanceColumn, indentation, wrappedDestinationLine, commentLayout };
