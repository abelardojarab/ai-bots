const test = require("node:test");
const assert = require("node:assert/strict");
const { ringCandidates, nearestFeatureToward, routeKey } = require("../lib/npc/wayfinding");

test("Wayfinding - stepping stone candidates get closer to the target, nearest first", () => {
  const from = { x: 0, y: 69, z: 0 }, target = { x: 30, y: 73, z: 0 };
  const c = ringCandidates(from, target);
  assert.ok(c.length > 10);
  const d = (p) => Math.hypot(p.x - target.x, p.z - target.z);
  assert.ok(c.every((p) => d(p) < 30 - 1.5), "every candidate is closer than the start");
  for (let i = 1; i < c.length; i++) assert.ok(d(c[i - 1]) <= d(c[i]), "sorted by distance to target");
  assert.ok(c.some((p) => p.x === 10 && p.z === 0) && c.some((p) => p.x === 20 && p.z === 0), "line points at 1/3 and 2/3");
});

test("Wayfinding - nearest climbable feature toward the target, and route keys", () => {
  const f = nearestFeatureToward([{ x: 0, y: 70, z: 0 }, { x: 25, y: 71, z: 3 }], { x: 30, y: 73, z: 0 });
  assert.equal(f.x, 25);
  assert.equal(routeKey({ x: -30.4, z: 155.2 }, "West Stand "), "west stand@-30,156");
  assert.equal(routeKey({ x: 1, z: 1 }), "0,0");
});
