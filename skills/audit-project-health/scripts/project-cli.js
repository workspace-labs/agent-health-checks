"use strict";

const { humanReport, terminalText } = require("./project-report");

const USAGE = "Usage: node scripts/audit-project.js --path /absolute/project [--json] [--id id] [--name name] [--profile workspace] [--max-files n] [--max-file-bytes n] [--max-total-bytes n] [--max-duration-ms n]";
const valueOptions = new Map([
  ["--path", "projectPath"], ["--id", "projectId"], ["--name", "projectName"], ["--profile", "profile"],
]);
const limitOptions = new Map([
  ["--max-files", "maxFiles"], ["--max-file-bytes", "maxFileBytes"],
  ["--max-total-bytes", "maxTotalBytes"], ["--max-duration-ms", "maxDurationMs"],
]);

class DuplicateOptionError extends Error {}

function parseArgs(argv) {
  const options = { limits: {} };
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") options.json = true;
    else if (arg === "--version") options.version = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else {
      const equals = arg.indexOf("=");
      const key = equals < 0 ? arg : arg.slice(0, equals);
      if (!valueOptions.has(key) && !limitOptions.has(key)) throw new Error("Unknown option: " + arg);
      const value = equals < 0 ? argv[++i] : arg.slice(equals + 1);
      if (!value || value.startsWith("--")) throw new Error(key + " requires a value.");
      if (seen.has(key)) throw new DuplicateOptionError("Duplicate option: " + key);
      seen.add(key);
      if (limitOptions.has(key)) {
        const number = Number(value);
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1) {
          throw new Error(key + " requires a positive whole number.");
        }
        options.limits[limitOptions.get(key)] = number;
      } else {
        if (key === "--profile" && value !== "workspace") throw new Error("Unknown profile: " + value);
        options[valueOptions.get(key)] = value;
      }
    }
  }
  if (!options.projectPath && !options.help && !options.version) throw new Error("--path is required.");
  return options;
}

function writeOutput(output, exitCode) {
  function writeError(error) {
    if (error.code === "EPIPE") return;
    exitCode = 1;
    process.exitCode = exitCode;
    process.stderr.write(terminalText(`Could not write Project Checker output: ${error.message}`) + "\n");
  }
  process.stdout.once("error", writeError);
  try {
    process.stdout.write(output + "\n");
  } catch (error) {
    writeError(error);
  }
  return exitCode;
}

function run(argv, auditProject, version) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(terminalText(error.message) + "\n");
    if (!(error instanceof DuplicateOptionError)) process.stderr.write(USAGE + "\n");
    return 1;
  }
  if (options.version || options.help) {
    return writeOutput(options.version ? version : USAGE, 0);
  }
  const report = auditProject(options);
  const exitCode = report.statusKey === "unavailable" ? 1 : report.statusKey === "attention" ? 2 : 0;
  return writeOutput(options.json ? JSON.stringify(report, null, 2) : humanReport(report), exitCode);
}

module.exports = { run };
