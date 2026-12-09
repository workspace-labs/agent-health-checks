"use strict";

const path = require("node:path");
const { withProjectText, withNoticePaths, hiddenInTerminal } = require("./project-report");
const { maskJsxForCodeRules } = require("./import-context");
const { bundleSourceEvidence } = require("./source-evidence");

const webpackMarker = /\b__webpack_require__\b/;
const browserifyLookup = "e[i][0].call(p.exports,function(r){var n=e[i][1][r];return o(n||r)},p,p.exports,r,e,n,t)";
const browserifyPrelude = "function r(e,n,t){function o(i,f){if(!n[i]){if(!e[i]){";
const prefixBytes = 64 * 1024;
const lineLimit = 5000;
const lineBreak = /\r\n|[\r\n\u2028\u2029]/;

function hasBrowserifyMarker(text) {
  return text.includes(browserifyPrelude) && text.includes(browserifyLookup);
}

function isBundledSource({ rel, text }, timeExpired = () => false) {
  if (path.posix.basename(rel).includes(".min.")) return true;
  const mayHaveWebpack = webpackMarker.test(text);
  const mayHaveMarker = mayHaveWebpack || hasBrowserifyMarker(text);
  const prefix = text.length > lineLimit
    ? Buffer.from(text.slice(0, prefixBytes)).subarray(0, prefixBytes).toString("utf8") : "";
  const mayHaveLongLine = prefix.split(lineBreak).some(line => line.length > lineLimit);
  if (!mayHaveMarker && !mayHaveLongLine) return false;

  // The JSX parser needs the closing tag even when it falls after the line prefix.
  const source = maskJsxForCodeRules(text, rel, timeExpired, { excludeMarkupFromLength: true });
  if (source === null) return null;
  const evidence = bundleSourceEvidence(mayHaveMarker ? source : source.slice(0, prefix.length), rel, timeExpired, mayHaveWebpack);
  if (evidence === null) return null;
  const { code, webpack } = evidence;
  if (webpack || (mayHaveMarker && hasBrowserifyMarker(code))) return true;
  return mayHaveLongLine && code.slice(0, prefix.length).split(lineBreak).some(line => {
    if (line.length <= lineLimit) return false;
    const outsideLiterals = line.replaceAll("\0", "");
    return outsideLiterals.length > lineLimit && /\S/.test(outsideLiterals) && Array.from(outsideLiterals).length > lineLimit;
  });
}

function bundledSourceNotices(sortedFilePaths) {
  const notices = [];
  for (let index = 0; index < sortedFilePaths.length; index += 10) {
    const paths = sortedFilePaths.slice(index, index + 10);
    const announcement = index === 0
      ? `Code rules skipped ${sortedFilePaths.length} bundled or minified file${sortedFilePaths.length === 1 ? "" : "s"}`
      : "More bundled or minified files skipped";
    const notice = withProjectText({ code: "bundled-files-not-judged", actionable: false }, format => ({
      message: `${announcement}: ${paths.map(format).join(", ")}.`,
    }));
    const listed = withNoticePaths(notice, index === 0 ? sortedFilePaths : paths, `${announcement}:`);
    notices.push(index === 0 ? listed : hiddenInTerminal(listed));
  }
  return notices;
}

module.exports = { isBundledSource, bundledSourceNotices };
