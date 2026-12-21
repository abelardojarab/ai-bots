const test = require("node:test");
const assert = require("node:assert/strict");
const { belongs, dayPhase } = require("../lib/villagers");

const worker = {
  jobSite: { x: 0, y: 69, z: 0 },
  assignedBed: { x: 100, y: 69, z: 0 },
};
const at = (x) => ({ x, y: 69, z: 0 });

test("by day a worker more than 24 blocks from work goes back", () => {
  assert.equal(belongs(worker, at(25), "day"), "work");
  assert.equal(belongs(worker, at(24), "day"), null);
});

test("at night a worker more than 24 blocks from its bed goes home", () => {
  assert.equal(belongs(worker, at(75), "night"), "home");
  assert.equal(belongs(worker, at(76), "night"), null);
});

test("the assigned bed wins; the claimed bed is the fallback", () => {
  const both = { ...worker, home: at(0) };
  assert.equal(belongs(both, at(0), "night"), "home");
  const claimed = { jobSite: worker.jobSite, home: at(100) };
  assert.equal(belongs(claimed, at(0), "night"), "home");
  assert.equal(belongs(claimed, at(90), "night"), null);
});

test("a villager with no bed is left where it is at night", () => {
  const homeless = { jobSite: worker.jobSite, home: null };
  assert.equal(belongs(homeless, at(0), "night"), null);
});

test("nobody is moved when the phase is unknown", () => {
  assert.equal(belongs(worker, at(50), null), null);
});

test("the day and night phases end where their bounds say", () => {
  const cases = [[1000, null], [1001, "day"], [10999, "day"], [11000, null],
    [12499, null], [12500, "night"], [22999, "night"], [23000, null]];
  for (const [ticks, phase] of cases) {
    assert.equal(dayPhase(ticks), phase, String(ticks));
  }
});

test("an unknown or impossible time has no phase", () => {
  for (const ticks of [null, undefined, NaN, -5, 30000]) {
    assert.equal(dayPhase(ticks), null, String(ticks));
  }
});
