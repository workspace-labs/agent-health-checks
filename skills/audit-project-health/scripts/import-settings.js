"use strict";

const path = require("node:path");

const BUNDLERS = ["vite", "next", "webpack", "react-native", "expo", "react-scripts", "parcel", "esbuild",
  "@vue/cli-service", "@sveltejs/kit", "astro"];

function afterConfigTrivia(text, index) {
  while (index < text.length) {
    if (/\s/.test(text[index])) index++;
    else if (text.startsWith("//", index)) {
      while (index < text.length && !/[\r\n]/.test(text[index])) index++;
    } else if (text.startsWith("/*", index)) {
      const end = text.indexOf("*/", index + 2);
      if (end < 0) throw new SyntaxError("Unterminated comment");
      index = end + 2;
    } else break;
  }
  return index;
}

function configJson(file) {
  if (!file || file.skipped || file.binary) return null;
  try {
    const text = file.text;
    const chunks = [];
    let previous = "";
    for (let index = afterConfigTrivia(text, 0); index < text.length; index = afterConfigTrivia(text, index)) {
      const start = index++;
      if (text[start] === '"') {
        while (index < text.length) {
          if (text[index] === "\\") index += 2;
          else if (text[index++] === '"') break;
        }
      }
      const next = afterConfigTrivia(text, index);
      const trailingComma = text[start] === "," && (text[next] === "}" || text[next] === "]") &&
        previous && !/[\[{,:]/.test(previous);
      if (!trailingComma) {
        chunks.push(text.slice(start, index));
        if (next !== index) chunks.push(" ");
      }
      previous = text[start];
      index = next;
    }
    const value = JSON.parse(chunks.join(""));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

function insidePath(rel) {
  return rel !== ".." && !rel.startsWith("../") && !path.posix.isAbsolute(rel) && !path.win32.isAbsolute(rel);
}

function configurationPath(dir, value) {
  if (typeof value !== "string" || !value || /[\x00-\x1f]/.test(value)) return "";
  const portable = value.replace(/\\/g, "/");
  if (path.posix.isAbsolute(portable) || path.win32.isAbsolute(portable)) return "";
  const rel = path.posix.join(dir, portable);
  return insidePath(rel) ? rel : "";
}

function readRootDirs(name, config, fileMap, visited, steps, timeExpired) {
  if (!config || visited.has(name) || timeExpired()) return null;
  visited.add(name);
  const directory = path.posix.dirname(name);
  let rootDirs = [];
  const extensions = Array.isArray(config.extends) ? config.extends : [config.extends];
  for (const target of extensions) {
    if (target === undefined) continue;
    if (typeof target !== "string" || path.win32.isAbsolute(target) || path.posix.isAbsolute(target)) return null;
    if (!/^\.{1,2}[/\\]/.test(target)) continue; // Package configs are outside the scan's contract.
    if (steps === 5) return null;
    let inherited = configurationPath(directory, target);
    if (!inherited) return null;
    if (!fileMap.has(inherited) && !inherited.endsWith(".json")) inherited += ".json";
    if (timeExpired()) return null;
    rootDirs = readRootDirs(inherited, configJson(fileMap.get(inherited)), fileMap, visited, steps + 1, timeExpired);
    if (rootDirs === null) return null;
  }
  visited.delete(name);
  const configured = config.compilerOptions?.rootDirs;
  if (configured === undefined) return rootDirs;
  if (!Array.isArray(configured)) return null;
  const dirs = configured.map(value => configurationPath(directory, value));
  return dirs.every(Boolean) ? [...new Set(dirs)] : null;
}

function importProjectContext({ pkg, fileMap, rootEntries, timeExpired = () => false }) {
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const hasDep = name => Object.hasOwn(deps, name);
  const tsconfig = fileMap.has("tsconfig.json") && !timeExpired() ? configJson(fileMap.get("tsconfig.json")) : null;
  const jsconfig = fileMap.has("jsconfig.json") && !timeExpired() ? configJson(fileMap.get("jsconfig.json")) : null;
  const bundler = BUNDLERS.some(hasDep) || [tsconfig, jsconfig].some(config =>
    config?.compilerOptions?.allowJs === true || config?.compilerOptions?.moduleResolution === "bundler");
  const rootDirs = rootEntries.some(entry => entry.name === "tsconfig.json")
    ? readRootDirs("tsconfig.json", tsconfig, fileMap, new Set(), 0, timeExpired)
    : [];
  const declaredOutDir = configurationPath(".", tsconfig?.compilerOptions?.outDir);
  const outDir = [".", "src", "app"].includes(declaredOutDir) ? "" : declaredOutDir;
  return {
    bundler, rootDirs, outDir,
    mobile: hasDep("react-native") || hasDep("expo"), vue: hasDep("@vue/cli-service"),
  };
}

module.exports = { importProjectContext };
