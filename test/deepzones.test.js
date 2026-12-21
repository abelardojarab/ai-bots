const test = require("node:test");
const assert = require("node:assert/strict");
const { inDeepZone } = require("../lib/deepzones");
const { TownContext, setGlobalContext } = require("../lib/context");
const { movementMethods } = require("../lib/npc/movement");

const stair = { x1: -262, x2: -193, y1: 13, y2: 66, z1: 58, z2: 73 };

test("inside a zone counts at both ends; outside, or no zones, does not",
  () => {
    for (const [x, y, z] of [[-262, 13, 58], [-192.1, 66.9, 73.9]]) {
      assert.equal(inDeepZone({ x, y, z }, [stair]), true);
    }
    for (const [x, y, z] of [[-262.1, 20, 60], [-192, 20, 60],
      [-200, 12.9, 60], [-200, 67, 60], [-200, 20, 57.9], [-200, 20, 74]]) {
      assert.equal(inDeepZone({ x, y, z }, [stair]), false, `${x} ${y} ${z}`);
    }
    assert.equal(inDeepZone({ x: -200, y: 20, z: 60 }, undefined), false);
  });

// Runs one rescue round for an NPC at position that has been low for a
// minute.
async function rescueAt(position, deepZones) {
  setGlobalContext(new TownContext({ behaviors: { deepZones } }));
  const reasons = [];
  const npc = { ...movementMethods, _lowSince: Date.now() - 60000,
    bot: { entity: { position, isInWater: false }, on: () => {},
      blockAt: () => ({ name: "stone" }), pathfinder: {} },
    rescueHome: async (reason) => reasons.push(reason) };
  await npc.rescueTick();
  return reasons;
}

test("an NPC deep in a mine stair is not taken home as fallen; one as "
  + "deep outside it is", async () => {
  const { Vec3 } = require("vec3");
  assert.deepEqual(await rescueAt(new Vec3(-240.5, 31, 66.5), [stair]), []);
  assert.deepEqual(await rescueAt(new Vec3(-140.5, 31, 66.5), [stair]),
    ["fell down a hole"]);
});

test("each mine stair point under y 62, where the rescue timer starts, is "
  + "in a deep zone", () => {
    const areas = require("../config/areas.json");
    const behaviors = require("../config/behaviors.json");
    const mine = areas["mining company"].areas.mine;
    const low = [...mine.via, mine].filter((point) => point.y < 62);
    assert.ok(low.length > 3);
    for (const point of low) {
      assert.equal(inDeepZone(point, behaviors.deepZones), true,
        `${point.x} ${point.y} ${point.z}`);
    }
  });
