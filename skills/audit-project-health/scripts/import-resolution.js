"use strict";

const path = require("node:path");
const { ROOT_OUTPUT_DIRS, displayPath } = require("./project-collection");
const { resolveNodeEntry } = require("./project-paths");
const { parsePackage } = require("./package-text");
const { importProjectContext } = require("./import-settings");

const IMPORT_EXT = ["", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".json"];
const TS_SUBSTITUTIONS = {
  ".js": [".ts", ".tsx", ".d.ts"], ".jsx": [".ts", ".tsx", ".d.ts"],
  ".mjs": [".mts", ".d.mts"], ".cjs": [".cts", ".d.cts"],
};
const MOBILE_PLATFORMS = [".ios", ".android", ".native", ".web"];
const MOBILE_DENSITIES = ["@1.5x", "@2x", "@3x", "@4x"];

function importDiskPath(file, spec) {
  // Resource queries and fragments do not belong to the on-disk path.
  return path.posix.join(path.posix.dirname(file.rel), spec.split(/[?#]/, 1)[0]);
}

function candidateFiles(base, typescript, { bundler, mobile, vue }) {
  const extension = path.posix.extname(base);
  const defaultExtensions = typescript || (!extension && bundler)
    ? IMPORT_EXT : IMPORT_EXT.filter(ext => ext !== ".ts" && ext !== ".tsx");
  const extensions = [...defaultExtensions, ".node"];
  if (typescript) extensions.push(".d.ts");
  if (!extension && vue) extensions.push(".vue");
  const stem = extension ? base.slice(0, -extension.length) : base;
  const substitutions = typescript ? TS_SUBSTITUTIONS[extension] || [] : [];
  const candidates = [
    ...substitutions.map(ext => stem + ext),
    ...extensions.map(ext => base + ext),
    ...extensions.slice(1).map(ext => path.posix.join(base, "index" + ext)),
  ];
  if (mobile) {
    const endings = extension ? [extension, ...substitutions] : extensions.slice(1);
    for (const suffix of MOBILE_PLATFORMS) {
      for (const ext of endings) candidates.push(stem + suffix + ext);
    }
    if (/^\.(?:png|jpe?g|gif|webp)$/i.test(extension)) {
      for (const suffix of MOBILE_DENSITIES) candidates.push(stem + suffix + extension);
    }
  }
  return candidates;
}

function createImportResolver({ root, probe, fileMap, importContext, isIgnored = () => false, timeExpired = () => false }) {
  function knownOutputFolder(rel) {
    const name = path.posix.basename(rel);
    return name === "node_modules" || (name !== "vendor" && ROOT_OUTPUT_DIRS.has(name)) || rel === importContext.outDir;
  }

  function missingOutputFolder(absolute) {
    const rel = displayPath(root, absolute);
    if (rel === "." || rel === ".." || rel.startsWith("../") || path.isAbsolute(rel)) return "";
    const parts = rel.split("/");
    let prefix = "";
    for (const [index, part] of parts.entries()) {
      prefix = prefix ? `${prefix}/${part}` : part;
      const known = knownOutputFolder(prefix);
      // The final name can be a filename even without an extension. An ignore
      // rule only proves it is an intended directory when the rule requires one.
      const leaf = index === parts.length - 1;
      const target = path.resolve(root, prefix);
      const directory = probe(target, "directory");
      if (directory === true) continue;
      if (directory === null || probe(target) !== false) return timeExpired() ? null : "";
      const excluded = known || isIgnored(prefix, leaf);
      return timeExpired() ? null : excluded ? prefix : "";
    }
    return "";
  }

  function directLookup(base, typescript, onResolved) {
    let absent = false;
    for (const rel of candidateFiles(base, typescript, importContext)) {
      if (fileMap.has(rel)) {
        onResolved(rel);
        return true;
      }
      const exists = probe.locate(path.resolve(root, rel), "file", true);
      if (typeof exists === "string") {
        onResolved(displayPath(root, exists));
        return true;
      }
      if (exists === null) absent = null;
    }

    // Only already-collected manifests supply a directory's main. The probe never reads content.
    const directory = path.resolve(root, base);
    const manifest = probe.locate(path.join(directory, "package.json"), "file", true);
    if (!manifest) return manifest === null ? null : absent;
    const metadata = fileMap.get(displayPath(root, manifest));
    if (!metadata || metadata.skipped || metadata.binary) return null;
    const { value: pkg, problem } = parsePackage(metadata);
    if (problem) return null;
    if (typeof pkg?.main !== "string" || !pkg.main) return absent;
    const main = path.resolve(directory, pkg.main);
    const resolved = resolveNodeEntry(main, candidate => {
      const found = probe.locate(candidate, "file");
      if (typeof found !== "string") return found;
      onResolved(displayPath(root, found));
      return true;
    });
    if (resolved !== false) return resolved;
    if (absent === null) return null;
    const output = missingOutputFolder(main);
    return output === "" ? false : output;
  }

  function resolveRelativeImport(file, base, onResolved = () => {}) {
    const typescript = /\.(?:tsx?|mts|cts)$/i.test(file.rel);
    const direct = directLookup(base, typescript, onResolved);
    if (direct === true || typeof direct === "string") return direct;

    let unresolved = direct;
    const { rootDirs } = importContext;
    if (rootDirs?.length) {
      // TypeScript rebases the path on the longest rootDirs prefix of the target.
      const sourceRoot = rootDirs.filter(dir => base === dir || base.startsWith(dir + "/"))
        .sort((left, right) => right.length - left.length)[0] || (rootDirs.includes(".") ? "." : "");
      if (sourceRoot && base !== ".." && !base.startsWith("../")) {
        const suffix = path.posix.relative(sourceRoot, base);
        for (const dir of rootDirs) {
          if (dir === sourceRoot) continue;
          if (probe(path.resolve(root, dir), "directory") !== true) {
            unresolved = null;
            continue;
          }
          const found = directLookup(path.posix.join(dir, suffix), typescript, onResolved);
          if (found === true) return true;
          if (found === null) unresolved = null;
        }
      }
    }
    if (unresolved === null) return null;
    const output = missingOutputFolder(path.resolve(root, base));
    if (output !== "") return output;
    return rootDirs === null ? null : false;
  }

  return { resolveRelativeImport, missingOutputFolder };
}

module.exports = { importProjectContext, createImportResolver, importDiskPath };
