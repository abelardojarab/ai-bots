const test = require("node:test");
const assert = require("node:assert/strict");
const { inward, hingeFor, hingeSide, withState } = require("../lib/doorrules");

test("an entrance door faces into the building", () => {
  assert.equal(inward("south"), "north");
  assert.equal(inward("east"), "west");
});

test("a double door's halves hinge on their outer sides, so they swing apart", () => {
  // wall along x, outside to the south: doors face north; looking north, left is west (smaller x)
  assert.equal(hingeFor("north", { x: -4, z: 44 }, { x: -3, z: 44 }), "left");
  assert.equal(hingeFor("north", { x: -3, z: 44 }, { x: -4, z: 44 }), "right");
  // facing south, left is east
  assert.equal(hingeFor("south", { x: 5, z: 0 }, { x: 4, z: 0 }), "left");
  // wall along z, doors facing east: left is north (smaller z)
  assert.equal(hingeFor("east", { x: 0, z: 9 }, { x: 0, z: 10 }), "left");
});

test("a single door turned around keeps its hinge on the same side of the doorway", () => {
  const side = hingeSide("south", "left");   // east
  assert.deepEqual(side, [1, 0]);
  assert.equal(hingeFor("north", { x: 0, z: 0 }, null, side), "right");
});

test("withState changes only the given properties", () => {
  assert.equal(withState("minecraft:oak_door[facing=south,half=lower,hinge=left,open=false,powered=false]", { facing: "north", hinge: "right" }),
    "minecraft:oak_door[facing=north,half=lower,hinge=right,open=false,powered=false]");
});
