const test = require("node:test");
const assert = require("node:assert/strict");
const { railColumns } = require("../lib/railings");
const { pillarColumns } = require("../lib/supports");

// a 1-wide stair at x 0 climbing one block per step along z, over ground at y 68
const stair = new Map(Array.from({ length: 10 }, (_, i) => [`0,${i}`, 69 + i]));
const ground = () => 68;

test("a climbing stair gets a 2-high rail on both sides, with no openings between steps", () => {
  const rails = railColumns(stair, ground);
  const side = rails.filter((c) => c.x === 1).sort((a, b) => a.z - b.z);
  assert.ok(rails.some((c) => c.x === -1));
  for (const c of side) assert.ok(c.to - c.from >= 1, "at least 2 high");
  for (let i = 1; i < side.length; i++) assert.ok(side[i].from <= side[i - 1].to && side[i - 1].from <= side[i].to, `rail open between z ${side[i - 1].z} and ${side[i].z}`);
});

test("the high end of a stair is closed off; the bottom step, one block up, is not", () => {
  const rails = railColumns(stair, ground);
  assert.ok(rails.some((c) => c.x === 0 && c.z === 10), "rail across the top end");
  assert.ok(!rails.some((c) => c.x === 0 && c.z === -1), "the way on at the bottom stays open");
});

test("a stair standing on the ground needs no rail", () => {
  const low = new Map([["0,0", 69], ["0,1", 69]]);
  assert.deepEqual(railColumns(low, ground), []);
});

test("pillars keep every raised column within 3 blocks of a support", () => {
  const raised = Array.from({ length: 30 }, (_, i) => ({ x: 0, z: i + 1, under: 72 + i }));
  const pillars = pillarColumns(raised, [{ x: 0, z: 0 }], 4);
  const all = [{ x: 0, z: 0 }, ...pillars];
  for (const c of raised) assert.ok(all.some((p) => Math.max(Math.abs(p.x - c.x), Math.abs(p.z - c.z)) <= 3), `z ${c.z} unsupported`);
  assert.ok(pillars.length <= 8, `too many pillars: ${pillars.length}`);
});

test("a structure already on the ground gets no pillars", () => {
  assert.deepEqual(pillarColumns([], [{ x: 0, z: 0 }]), []);
});
