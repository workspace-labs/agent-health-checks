"use strict";

const path = require("node:path");

const WORKSPACE_COMMANDS = new Set(["npm", "pnpm", "yarn", "turbo", "nx", "lerna"]);
const TEST_RUNNERS = new Set(["vitest", "jest", "mocha", "ava", "tap", "tape", "playwright"]);
const VALUE_OPTIONS = new Set([
  "-r", "--require", "--import", "--loader", "--experimental-loader", "--env-file", "--env-file-if-exists",
  "--conditions", "-C", "--inspect-port", "--title", "--test-name-pattern", "--test-skip-pattern",
  "--test-reporter", "--test-reporter-destination", "--test-concurrency", "--test-shard", "--test-timeout",
  "--experimental-config-file", "--experimental-test-coverage-exclude",
  "--experimental-test-coverage-include", "--snapshot-blob", "--icu-data-dir", "--openssl-config",
  "-P", "--project", "--compiler", "--compilerOptions", "-O", "--ignore", "--transpiler",
  "--scopeDir", "--tsconfig", "--config", "-c", "--cwd", "--env", "--preload", "--filter",
  "--permissions", "--location", "--seed", "--v8-flags", "--node-modules-dir", "--vendor",
]);
const FLAG_OPTIONS = new Set([
  "--test", "--test-only", "--experimental-test-coverage", "--experimental-strip-types", "--experimental-transform-types",
  "--experimental-specifier-resolution", "--enable-source-maps", "--no-warnings", "--trace-warnings",
  "--trace-deprecation", "--no-deprecation", "--inspect", "--inspect-brk", "--watch", "--no-watch",
  "--experimental-vm-modules", "--experimental-fetch", "--no-experimental-fetch", "--experimental-permission",
  "--permission", "--allow-all", "-A", "--no-check", "--quiet", "-q", "--cached-only", "--no-prompt", "--experimental-default-config-file",
  "--transpileOnly", "-T", "--esm", "--files", "--swc", "--skipProject", "--scope", "--pretty",
  "--no-install", "--yes", "-y", "--runInBand", "--passWithNoTests", "--no-cache",
]);
const NON_FILE_MODE = new Set([
  "-e", "--eval", "-p", "--print", "-c", "--check", "-i", "--interactive", "--run",
  "--help", "-h", "--version", "-v",
]);

// Read simple command lists as data. Shell expansions and compound syntax
// cannot prove the identity of a runner or any of its arguments.
function scriptCommands(command, timeExpired) {
  const commands = [];
  let words = [];
  let word = "";
  let quoted = false;
  let quote = "";
  function finishWord() {
    if (word || quoted) words.push(word);
    word = "";
    quoted = false;
  }
  for (let i = 0; i < command.length; i++) {
    if (i % 256 === 0 && timeExpired()) return null;
    const char = command[i];
    if (char === "\\" && quote !== "'") {
      const next = command[i + 1];
      if (next === undefined) return null;
      // Keep the path separators in an unquoted Windows path.
      if (/\s|["'\\;&|$]/.test(next)) { word += next; i++; }
      else word += char;
    } else if (char === quote) {
      quote = "";
    } else if (quote) {
      if (quote === '"' && /[$\x60]/.test(char)) return null;
      word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      quoted = true;
    } else if (/[;&|\n]/.test(char)) {
      finishWord();
      if (words.length) commands.push(words);
      words = [];
    } else if (/\s/.test(char)) {
      finishWord();
    } else if (/[$()\x60<>]/.test(char)) {
      return null;
    } else {
      word += char;
    }
  }
  if (quote) return null;
  finishWord();
  if (words.length) commands.push(words);
  return commands;
}

function commandName(value) {
  return path.posix.basename((value || "").replace(/\\/g, "/")).replace(/\.(?:exe|cmd)$/i, "");
}

function commandStart(words) {
  return words.findIndex(word => !/^[A-Za-z_]\w*=/.test(word));
}

function scriptFileArgument(words, includeTestRunners = false) {
  let position = commandStart(words);
  if (position < 0) return null;
  let command = commandName(words[position++]);
  if (command === "cross-env") {
    while (/^[A-Za-z_]\w*=/.test(words[position] || "")) position++;
    command = commandName(words[position++]);
  }
  if (!includeTestRunners && command === "pnpm" && words[position] === "exec") {
    position++;
    command = commandName(words[position++]);
  }
  if (command === "dotenv") {
    const separator = words.indexOf("--", position);
    if (separator === -1) return null;
    position = separator + 1;
    command = commandName(words[position++]);
  }
  if (command === "npx") {
    while (["--yes", "-y", "--no-install"].includes(words[position])) position++;
    command = commandName(words[position++]);
  }
  if (WORKSPACE_COMMANDS.has(command)) return null;
  if (command === "deno" && words[position++] !== "run") return null;
  if (command === "bun" && words[position] === "run") position++;
  else if (command === "bun" && ["test", "build", "x", "install"].includes(words[position])) return null;
  const interpreter = ["node", "tsx", "ts-node", "bun", "deno"].includes(command);
  if (!interpreter && !includeTestRunners) return null;
  // A framework runner may start with a subcommand before the first operand.
  if (TEST_RUNNERS.has(command) && ["run", "test", "watch", "related"].includes(words[position])) position++;
  for (; position < words.length; position++) {
    const token = words[position];
    if (token === "--") return words[position + 1] || null;
    if (!token.startsWith("-")) return token;
    if (token === "-") return null;
    const [option, value] = token.split("=", 2);
    if (interpreter && NON_FILE_MODE.has(option)) return null;
    if (VALUE_OPTIONS.has(option)) {
      if (value === undefined) position++;
    } else if (!FLAG_OPTIONS.has(option) && !/^(?:-r|-P|-O).+/.test(option) &&
        !/^--(?:allow|deny)-(?:read|write|env|run|net|sys|ffi|import|child-process|worker)(?:$|-)/.test(option) &&
        !/^--(?:max-old-space-size|stack-size|dns-result-order)$/.test(option)) {
      return null;
    } else if (value === undefined && /^--(?:max-old-space-size|stack-size|dns-result-order)$/.test(option)) {
      position++;
    }
  }
  return null;
}

module.exports = { scriptCommands, scriptFileArgument, commandStart };
