const test = require("node:test");
const assert = require("node:assert/strict");
const { Milestones, DEFAULT_MILESTONES } = require("../lib/milestones");

test("Milestones - initializes with default town curriculum", () => {
  const miles = new Milestones("mock");
  const all = miles.all();

  assert.ok(all.length >= 6);
  assert.ok(miles.get("outer_walls"));
  assert.ok(miles.get("wall_railway"));
  assert.ok(miles.get("titanic_liner"));
  assert.ok(miles.get("central_storehouse"));
  assert.ok(miles.get("town_gazette"));
});

test("Milestones - tracks completion and in-progress objectives", () => {
  const miles = new Milestones("mock");

  const completedBefore = miles.completed().length;
  assert.equal(miles.get("sustainable_agriculture").status, "in_progress");

  miles.complete("sustainable_agriculture", "harvesting regular honey and wool");

  const updated = miles.get("sustainable_agriculture");
  assert.equal(updated.status, "completed");
  assert.equal(updated.note, "harvesting regular honey and wool");
  assert.ok(updated.completedAt);
  assert.equal(miles.completed().length, completedBefore + 1);
});

test("Milestones - summary formats concise progress overview", () => {
  const miles = new Milestones("mock");
  const summary = miles.summary();

  assert.ok(summary.includes("Milestones:"));
  assert.ok(summary.includes("completed"));
  assert.ok(summary.includes("in progress"));
});
