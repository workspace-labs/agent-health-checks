"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { scanBudget } = require("../skills/audit-project-health/scripts/project-budget");

test("G3 samples process CPU no more than once in each two-millisecond interval", t => {
  let monotone = 0;
  let samples = 0;
  let used = 0;
  t.mock.method(performance, "now", () => monotone);
  t.mock.method(process, "cpuUsage", () => {
    samples++;
    return { user: used, system: 0 };
  });

  const budget = scanBudget({ maxDurationMs: 20 });
  used = 20000;
  for (const now of [0, 0.25, 1, 1.999]) {
    monotone = now;
    assert.equal(budget.expired(), false);
    assert.equal(samples, 1);
  }

  monotone = 2;
  assert.equal(budget.expired(), true);
  assert.equal(samples, 2);
  assert.deepEqual(budget.scan().stoppedBy, ["time"]);

  monotone = 3.999;
  assert.equal(budget.expired(), true);
  assert.equal(samples, 2);
});

test("G3 uses the monotonic wall clock to account for time spent waiting without CPU", t => {
  let monotone = 0;
  t.mock.method(performance, "now", () => monotone);
  t.mock.method(Date, "now", () => 1000);
  t.mock.method(process, "cpuUsage", () => ({ user: 0, system: 0 }));

  const budget = scanBudget({ maxDurationMs: 20 });
  monotone = 199.999;
  assert.equal(budget.expired(), false);
  monotone = 200;
  assert.equal(budget.expired(), true);
  assert.deepEqual(budget.scan().stoppedBy, ["wall"]);
});
