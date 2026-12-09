"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { quoteProjectValue, withTerminalText } = require("./project-report");

function directoryStats(directory, timeExpired) {
  if (timeExpired()) return null;
  try {
    const stats = fs.statSync(directory, { bigint: true });
    return stats.isDirectory() ? stats : null;
  } catch { return null; }
}

function identity(stats) {
  return `${stats.dev}:${stats.ino}`;
}

function resolveDirectory(lookup, timeExpired) {
  if (timeExpired()) return null;
  try {
    const value = lookup();
    if (typeof value !== "string" || !value.length || timeExpired()) return null;
    const directory = fs.realpathSync.native(value);
    const stats = directoryStats(directory, timeExpired);
    return stats && { directory, stats };
  } catch { return null; }
}

function rememberAncestors(directory, stats, paths, identities, timeExpired) {
  for (let current = directory; ; current = paths.dirname(current)) {
    if (timeExpired()) return;
    const currentStats = current === directory ? stats : directoryStats(current, timeExpired);
    if (currentStats) identities.add(identity(currentStats));
    if (paths.dirname(current) === current) return;
  }
}

function resolveHome(timeExpired = () => false) {
  const platform = os.platform();
  const windows = platform === "win32";
  const paths = windows ? path.win32 : path.posix;
  const setting = process.env.HOME;
  const profile = windows ? process.env.USERPROFILE : undefined;
  const home = resolveDirectory(() => os.homedir(), timeExpired) ??
    resolveDirectory(() => setting && paths.resolve(setting), timeExpired) ??
    resolveDirectory(() => os.userInfo().homedir, timeExpired);
  const identities = new Set();
  const filesystemRoot = home ? paths.parse(home.directory).root : windows ? null : "/";
  const guard = { filesystemRoot, paths, identities };
  if (home) {
    guard.homeIdentity = identity(home.stats);
    rememberAncestors(home.directory, home.stats, paths, identities, timeExpired);
    // APFS can expose the same Data directory below a firmlink and its backing mount.
    // The root and Data mount can report the same device, so verify the two home identities.
    if (platform === "darwin") {
      const data = "/System/Volumes/Data";
      const alias = data + home.directory;
      const dataStats = directoryStats(data, timeExpired);
      const aliasStats = dataStats?.dev === home.stats.dev ? directoryStats(alias, timeExpired) : null;
      if (aliasStats && identity(aliasStats) === identity(home.stats)) {
        rememberAncestors(alias, aliasStats, paths, identities, timeExpired);
      }
    }
    return guard;
  }
  if (filesystemRoot) {
    const rootStats = directoryStats(filesystemRoot, timeExpired);
    if (rootStats) identities.add(identity(rootStats));
  }
  if (timeExpired()) return guard;
  const configuredHome = setting ?? profile;
  const policy = windows ? "still refuses every drive root" : "checked filesystem roots only";
  const message = homeSetting => `Could not resolve the home folder (HOME=${homeSetting}); the home-folder guard ${policy}.`;
  guard.notice = withTerminalText({ code: "home-not-resolved", actionable: false, message: message(configuredHome) },
    { message: message(quoteProjectValue(configuredHome)) });
  return guard;
}

function refusesRoot(directory, home, timeExpired = () => false) {
  const root = home.filesystemRoot ?? home.paths.parse(directory).root;
  if (directory.toLowerCase() === root.toLowerCase()) return true;
  const stats = directoryStats(directory, timeExpired);
  return Boolean(stats && home.identities.has(identity(stats)));
}

function canCheckLockfileParent(directory, home, timeExpired) {
  if (!home.homeIdentity) return false;
  const stats = directoryStats(directory, timeExpired);
  if (!stats) return false;
  const directoryIdentity = identity(stats);
  // Looking in the home folder itself is allowed. Its parents are off limits,
  // including when the scanned path reaches a backing-volume alias.
  return directoryIdentity === home.homeIdentity || !home.identities.has(directoryIdentity);
}

module.exports = { resolveHome, refusesRoot, canCheckLockfileParent };
