"use strict";

const CPU_SAMPLE_INTERVAL_MS = 2;

function boundLabels(limits) {
  return {
    files: `the ${limits.maxFiles}-file bound`,
    bytes: `the ${limits.maxTotalBytes}-byte text bound`,
    time: `the ${limits.maxDurationMs}ms time bound`,
    wall: `the ${limits.maxDurationMs * 10}ms wall-clock ceiling`,
  };
}

function scanBudget(limits, started = Date.now()) {
  // One monotonic reading serves the wall deadline and the CPU sampling gate.
  const now = performance.now.bind(performance);
  const start = now();
  const initialCpu = process.cpuUsage();
  const startingCpu = initialCpu.user + initialCpu.system;
  const cpuLimit = limits.maxDurationMs * 1000;
  const wallDeadline = start + limits.maxDurationMs * 10 - Math.max(0, Date.now() - started);
  let nextSample = start + CPU_SAMPLE_INTERVAL_MS;
  let sampledCpu = 0;
  const stops = new Set();
  const duration = () => Date.now() - started;

  function expired(fraction = 1) {
    const currentTime = now();
    if (currentTime >= nextSample) {
      const currentCpu = process.cpuUsage();
      sampledCpu = currentCpu.user + currentCpu.system - startingCpu;
      nextSample = currentTime + CPU_SAMPLE_INTERVAL_MS;
    }
    const time = sampledCpu >= cpuLimit * fraction;
    const wall = currentTime >= wallDeadline;
    if (time) stops.add("time");
    if (wall) stops.add("wall");
    return time || wall;
  }

  function scan(unjudgedSources = []) {
    const stoppedBy = ["files", "bytes", "time", "wall"].filter(bound => stops.has(bound));
    return { complete: !stoppedBy.length, stoppedBy, unjudgedSources };
  }

  function notice() {
    const labels = boundLabels(limits);
    const all = scan().stoppedBy.map(bound =>
      `Stopped ${bound === "files" || bound === "bytes" ? "at" : "after"} ${labels[bound]}.`);
    return all.length ? { code: "scan-limit", message: all.join(" ") } : null;
  }

  return { expired, duration, scan, notice, stop: bound => stops.add(bound) };
}

module.exports = { boundLabels, scanBudget };
