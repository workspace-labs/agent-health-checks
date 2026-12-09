"use strict";

const path = require("node:path");

const browserifyLookup = "e[i][0].call(p.exports,function(r){var n=e[i][1][r];return o(n||r)},p,p.exports,r,e,n,t)";
const browserifyPrelude = "function r(e,n,t){function o(i,f){if(!n[i]){if(!e[i]){";
const prefixBytes = 64 * 1024;
const lineLimit = 5000;

function isBundledSource({ rel, text }) {
  if (path.posix.basename(rel).includes(".min.") || /\b__webpack_require__\b/.test(text) ||
      (text.includes(browserifyPrelude) && text.includes(browserifyLookup))) return true;
  if (text.length <= lineLimit) return false;
  const prefix = Buffer.from(text.slice(0, prefixBytes)).subarray(0, prefixBytes).toString("utf8");
  return prefix.split(/\r\n|[\r\n\u2028\u2029]/).some(line => line.length > lineLimit && Array.from(line).length > lineLimit);
}

function bundledSourceNotices(sortedFilePaths) {
  const notices = [];
  for (let index = 0; index < sortedFilePaths.length; index += 10) {
    const paths = sortedFilePaths.slice(index, index + 10);
    const announcement = index === 0
      ? `Code rules skipped ${sortedFilePaths.length} bundled or minified file${sortedFilePaths.length === 1 ? "" : "s"}`
      : "More bundled or minified files skipped";
    notices.push({ code: "bundled-files-not-judged", actionable: false, message: `${announcement}: ${paths.join(", ")}.` });
  }
  return notices;
}

module.exports = { isBundledSource, bundledSourceNotices };
