"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { canCheckLockfileParent } = require("./project-home");

const LOCKFILE_NAMES = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];

function findLockfileParent(root, home, timeExpired) {
  let directory = root;
  for (let depth = 1; depth <= 5; depth++) {
    const parent = path.dirname(directory);
    if (parent === directory || !canCheckLockfileParent(parent, home, timeExpired)) break;
    directory = parent;
    for (const name of LOCKFILE_NAMES) {
      if (timeExpired()) return "";
      try {
        if (fs.lstatSync(path.join(directory, name), { throwIfNoEntry: false })?.isFile()) {
          return Array(depth).fill("..").join("/");
        }
      } catch { /* An inaccessible name supplies no lockfile evidence. */ }
    }
  }
  return "";
}

const VITE_GENERATORS = new Set([
  "vite-plugin-pwa", "@vite-pwa/astro", "@vite-pwa/nuxt", "@vite-pwa/qwik",
  "@vite-pwa/remix", "@vite-pwa/sveltekit", "@vite-pwa/vitepress",
]);
const WORKER_GENERATORS = new Set([
  "next-pwa", "@ducanh2912/next-pwa", "workbox-webpack-plugin", "@serwist/next",
]);

function pwaTools(pkg) {
  const dependencies = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const installed = Object.keys(dependencies).filter(name => dependencies[name]);
  const manifestGenerator = installed.find(name => VITE_GENERATORS.has(name));
  return {
    present: Boolean(manifestGenerator) || installed.some(name =>
      name === "workbox" || name === "serwist" || name.startsWith("@vite-pwa/") || WORKER_GENERATORS.has(name)),
    manifestGenerator,
    workerGenerator: manifestGenerator || installed.find(name => WORKER_GENERATORS.has(name)),
  };
}

module.exports = { LOCKFILE_NAMES, findLockfileParent, pwaTools };
