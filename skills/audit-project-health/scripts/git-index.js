"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { isUtf8 } = require("node:buffer");

const INDEX_LIMIT = 16 * 1024 * 1024;

function trackedPaths(bytes, version, hashBytes, timeExpired) {
  const end = bytes.length - hashBytes; // The trailing checksum is not used.
  const count = bytes.readUInt32BE(8);
  const fixed = 42 + hashBytes;
  if (end < 12 || count > Math.floor((end - 12) / (fixed + 2))) return null;
  const paths = new Set();
  let offset = 12;
  for (let entry = 0; entry < count; entry++) {
    if (entry % 256 === 0 && timeExpired()) return null;
    if (offset + fixed >= end) return null;
    const flags = bytes.readUInt16BE(offset + fixed - 2);
    const extended = Boolean(flags & 0x4000);
    const start = offset + fixed + (extended ? 2 : 0);
    if (start >= end || (extended && version === 2)) return null;
    if (extended && (bytes.readUInt16BE(start - 2) & ~0x6000)) return null;

    const length = flags & 0xfff;
    const nul = length === 0xfff ? bytes.indexOf(0, start) : start + length;
    if (nul <= start || nul >= end || bytes[nul] !== 0 || (length === 0xfff && nul - start < length)) return null;
    const name = bytes.subarray(start, nul);
    if (name.includes(0) || !isUtf8(name)) return null;
    const relative = name.toString("utf8");
    if (relative.split("/").some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git")) return null;

    const next = offset + Math.ceil((nul + 1 - offset) / 8) * 8;
    if (next > end || bytes.subarray(nul, next).some(byte => byte !== 0)) return null;
    paths.add(relative);
    offset = next;
  }
  while (offset < end) {
    if (timeExpired() || offset + 8 > end) return null;
    // Git marks optional extensions with an uppercase initial. A mandatory
    // extension, such as a split index, can hide entries this file cannot prove.
    if (bytes[offset] < 65 || bytes[offset] > 90) return null;
    offset += 8 + bytes.readUInt32BE(offset + 4);
    if (offset > end) return null;
  }
  return paths;
}

function addTrackedAliases(root, gitStat, paths, observedPaths, timeExpired) {
  if (!paths.size || !observedPaths.length) return paths;
  const unmatched = observedPaths.filter(relative => !paths.has(relative));
  if (!unmatched.length) return paths;
  if (timeExpired()) return null;
  let foldsCase = false;
  try {
    const alias = fs.lstatSync(path.join(root, ".GIT"));
    foldsCase = alias.isDirectory() && alias.dev === gitStat.dev && alias.ino === gitStat.ino;
  } catch (error) { if (error?.code !== "ENOENT") return null; }
  const normalizesUnicode = os.platform() === "darwin";
  if (!foldsCase && !normalizesUnicode) return paths;

  // A case-only rename on an insensitive volume can leave the old spelling in
  // the index. Git on macOS can also store canonically equivalent Unicode names.
  function key(relative) {
    const normalized = normalizesUnicode ? relative.normalize("NFC") : relative;
    return foldsCase ? normalized.toUpperCase() : normalized;
  }
  const keys = new Set();
  let count = 0;
  for (const relative of paths) {
    if (count++ % 256 === 0 && timeExpired()) return null;
    keys.add(key(relative));
  }
  for (const relative of unmatched) {
    if (keys.has(key(relative))) paths.add(relative);
  }
  return timeExpired() ? null : paths;
}

// A missing index can establish that no local index tracks a file.
// Read the path table as data, without running Git or interpreting repository config.
function readGitTrackedPaths(root, timeExpired, observedPaths = []) {
  if (timeExpired()) return null;
  const git = path.join(root, ".git");
  let gitStat;
  try { gitStat = fs.lstatSync(git); }
  catch (error) { return error?.code === "ENOENT" ? new Set() : null; }
  if (!gitStat.isDirectory() || timeExpired()) return null;

  const index = path.join(git, "index");
  let listed;
  try { listed = fs.lstatSync(index); }
  catch (error) {
    if (error?.code !== "ENOENT" || timeExpired()) return null;
    // A fresh repository can lack an index. Keep the finding if .git itself
    // disappeared or changed while checking the index path.
    try {
      const current = fs.lstatSync(git);
      if (current.isDirectory() && current.dev === gitStat.dev && current.ino === gitStat.ino && !timeExpired()) {
        return new Set();
      }
    } catch { /* The index path could not be verified. */ }
    return null;
  }
  let descriptor;
  try {
    if (!listed.isFile() || listed.size > INDEX_LIMIT || listed.size < 32 || timeExpired()) return null;
    if (fs.realpathSync(index) !== index || timeExpired()) return null;
    descriptor = fs.openSync(index, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    if (timeExpired()) return null;
    const opened = fs.fstatSync(descriptor);
    if (!opened.isFile() || opened.dev !== listed.dev || opened.ino !== listed.ino || opened.size !== listed.size) return null;

    const bytes = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < bytes.length && !timeExpired()) {
      const count = fs.readSync(descriptor, bytes, offset, Math.min(64 * 1024, bytes.length - offset), offset);
      if (!count) break;
      offset += count;
    }
    if (offset !== opened.size || timeExpired()) return null;
    const after = fs.lstatSync(index);
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino || after.size !== opened.size ||
        after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs ||
        fs.realpathSync(index) !== index || timeExpired()) return null;
    const version = bytes.readUInt32BE(4);
    if (bytes.toString("ascii", 0, 4) !== "DIRC" || (version !== 2 && version !== 3)) return null;
    // The on-disk signature is the same for SHA-1 and SHA-256. Prefer neither
    // layout if both appear valid, because an absence would be ambiguous.
    const sha1 = trackedPaths(bytes, version, 20, timeExpired);
    const sha256 = trackedPaths(bytes, version, 32, timeExpired);
    const paths = sha1 || sha256;
    if (timeExpired() || (sha1 && sha256) || !paths) return null;
    return addTrackedAliases(root, gitStat, paths, observedPaths, timeExpired);
  } catch { return null; }
  finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
}

module.exports = { readGitTrackedPaths };
