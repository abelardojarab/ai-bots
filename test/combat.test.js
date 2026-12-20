const test = require("node:test");
const assert = require("node:assert/strict");
const { parsePositions, MELEE, RANGED } = require("../lib/npc/combat");

test("parsePositions - reads every mob position from a /data get reply", () => {
  const reply = "Zombie has the following entity data: [1.5d, 69.0d, -3.25d]Zombie has the following entity data: [-40.0d, 70.5d, 12.0d]";
  assert.deepEqual(parsePositions(reply), [{ x: 1.5, y: 69, z: -3.25 }, { x: -40, y: 70.5, z: 12 }]);
  assert.deepEqual(parsePositions(""), []);
  assert.deepEqual(parsePositions(null), []);
});

test("creepers are fought from a distance, never with the sword", () => {
  assert.ok(RANGED.includes("creeper"));
  assert.ok(!MELEE.includes("creeper"));
});
