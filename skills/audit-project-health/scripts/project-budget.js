"use strict";

function scanBudget(limits, started = Date.now()) {
  const initialCpu = process.cpuUsage();
  const stops = new Set();
  const wallLimit = limits.maxDurationMs * 10;
  const duration = () => Date.now() - started;

  function expired(fraction = 1) {
    const current = process.cpuUsage();
    const micros = current.user + current.system - initialCpu.user - initialCpu.system;
    const time = micros >= limits.maxDurationMs * 1000 * fraction;
    const wall = duration() >= wallLimit;
    if (time) stops.add("time");
    if (wall) stops.add("wall");
    return time || wall;
  }

  function scan(unjudgedSources = []) {
    const stoppedBy = ["files", "bytes", "time", "wall"].filter(bound => stops.has(bound));
    return { complete: !stoppedBy.length, stoppedBy, unjudgedSources };
  }

  function notice() {
    const messages = {
      files: `Stopped at the ${limits.maxFiles}-file bound.`,
      bytes: `Stopped at the ${limits.maxTotalBytes}-byte text bound.`,
      time: `Stopped after the ${limits.maxDurationMs}ms time bound.`,
      wall: `Stopped after the ${wallLimit}ms wall-clock ceiling.`,
    };
    const all = scan().stoppedBy.map(bound => messages[bound]);
    return all.length ? { code: "scan-limit", message: all.join(" ") } : null;
  }

  return { expired, duration, scan, notice, stop: bound => stops.add(bound) };
}

module.exports = { scanBudget };
