"use strict";

const path = require("node:path");
const { SOURCE_EXT } = require("./project-collection");
const { scriptCommands, scriptFileArgument } = require("./package-commands");

function declaredCliFiles(pkg, normalizeDeclaredPath, timeExpired) {
  const bins = typeof pkg?.bin === "string" ? [pkg.bin] : Object.values(pkg?.bin || {});
  const entries = new Set(bins.map(normalizeDeclaredPath).filter(Boolean));
  for (const [name, command] of Object.entries(pkg?.scripts || {})) {
    if (timeExpired()) break;
    if (name === "start" || typeof command !== "string") continue;
    for (const words of scriptCommands(command, timeExpired) || []) {
      const file = normalizeDeclaredPath(scriptFileArgument(words));
      if (SOURCE_EXT.has(path.posix.extname(file).toLowerCase())) entries.add(file);
    }
  }
  return entries;
}

function declaredAppFiles(pkg, sources, normalizeDeclaredPath, timeExpired) {
  const entries = new Set();
  const pending = [pkg?.main, pkg?.["module"], pkg?.browser, pkg?.exports];
  const start = pkg?.scripts?.start;
  if (typeof start === "string") {
    for (const words of scriptCommands(start, timeExpired) || []) {
      pending.push(scriptFileArgument(words));
    }
  }
  while (pending.length && !timeExpired()) {
    const value = pending.pop();
    if (value && typeof value === "object") {
      for (const child of Object.values(value)) pending.push(child);
      continue;
    }
    const file = normalizeDeclaredPath(value);
    if (!file) continue;
    const candidates = [file, ...[...SOURCE_EXT].flatMap(ext => [file + ext, path.posix.join(file, "index" + ext)])];
    const found = candidates.find(candidate => sources.has(candidate));
    if (found) entries.add(found);
  }
  return entries;
}

function reachable(entries, sources, edges, timeExpired) {
  const marked = new Set();
  function visit(file) {
    if (!sources.has(file) || marked.has(file)) return;
    marked.add(file);
  }
  for (const entry of entries) visit(entry);
  let steps = 0;
  for (const file of marked) {
    if (steps++ % 128 === 0 && timeExpired()) return null;
    for (const dependency of edges.get(file) || []) {
      if (steps++ % 128 === 0 && timeExpired()) return null;
      visit(dependency);
    }
  }
  return marked;
}

// Unclassified app sources can still reach shared modules. Test-only imports
// don't make the command a product dependency.
function commandOnlySources({ sources, edges, commandEntries, appEntries, appSources = sources.keys(), timeExpired }) {
  if (!commandEntries.size) return new Set();
  const commands = reachable(commandEntries, sources, edges, timeExpired);
  if (!commands?.size) return new Set();
  const applicationRoots = new Set(appEntries);
  for (const file of appSources) {
    if (!commands.has(file)) applicationRoots.add(file);
  }
  const application = reachable(applicationRoots, sources, edges, timeExpired);
  if (!application || timeExpired()) return new Set();
  for (const file of application) commands.delete(file);
  return commands;
}

module.exports = { declaredCliFiles, declaredAppFiles, commandOnlySources };
