"use strict";

const path = require("node:path");
const { SOURCE_EXT, OTHER_LANGUAGES, isTestPath, isNonProductionSource } = require("./project-collection");
const { parsePackage } = require("./package-text");
const { withProjectText } = require("./project-report");

const MARKUP_AND_STYLES = new Set(["HTML", "CSS", "Sass", "Less"]);

function unexaminedLanguages(files, profile, timeExpired) {
  let js = 0;
  let other = 0;
  const languages = new Set();
  for (const file of files) {
    if (timeExpired()) return [];
    if (isNonProductionSource(file.rel, profile)) continue;
    const ext = path.posix.extname(file.rel).toLowerCase();
    if (SOURCE_EXT.has(ext) && !file.transportStream) js++;
    const language = OTHER_LANGUAGES.get(ext);
    if (language && !MARKUP_AND_STYLES.has(language)) {
      other++;
      languages.add(language);
    }
  }
  return other && (other >= 50 || other * 5 >= js + other) ? [...languages].sort() : [];
}

function applicationTestSources(edges, timeExpired) {
  const app = new Set();
  const pending = [];
  function addTargets(file) {
    for (const target of edges.get(file) || []) {
      if (timeExpired()) return;
      if (isTestPath(target) && !app.has(target)) {
        app.add(target);
        pending.push(target);
      }
    }
  }
  for (const file of edges.keys()) {
    if (timeExpired()) return app;
    if (!isTestPath(file)) addTargets(file);
  }
  for (let index = 0; index < pending.length && !timeExpired(); index++) addTargets(pending[index]);
  return app;
}

function nestedElectronFolders(files, notices, timeExpired) {
  const folders = new Set();
  for (const file of files) {
    if (timeExpired()) break;
    if (!file.rel.endsWith("/package.json")) continue;
    const { value: pkg } = parsePackage(file);
    if (!["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]
      .some(field => Object.hasOwn(pkg?.[field] || {}, "electron"))) continue;
    const folder = path.posix.dirname(file.rel);
    folders.add(folder);
    notices.push(withProjectText({ code: "nested-electron-package", actionable: false }, format => ({
      message: `Electron rules applied to nested package ${format(folder)}.`,
    })));
  }
  return folders;
}

function inElectronFolder(file, folders) {
  if (!folders.size) return false;
  for (let dir = path.posix.dirname(file); dir !== "."; dir = path.posix.dirname(dir)) {
    if (folders.has(dir)) return true;
  }
  return false;
}

module.exports = { unexaminedLanguages, applicationTestSources, nestedElectronFolders, inElectronFolder };
