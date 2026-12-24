// Which blocks count as misplaced.
const test = require("node:test"), assert = require("node:assert/strict");
const { dropped, atDoors, chunks } = require("../lib/strayblocks");

// Returns at() for a world of floor below y and air from it on, with
// changes ({ "x,y,z": name }).
const world = (y, floor, changes) => (...cell) => {
  const key = cell.join(",");
  return key in changes ? changes[key] : cell[1] < y ? floor : "air";
};

test("one loose soil block on a floor is an enderman's", () => {
  for (const soil of ["dirt", "grass_block", "gravel"]) {
    assert.equal(dropped(0, 80, 0, world(80, "oak_planks",
      { "0,80,0": soil })), true, soil);
  }
  assert.equal(dropped(0, 80, 0, world(80, "oak_planks",
    { "0,80,0": "oak_log" })), false, "no soil");
});

test("a planter, a bed of soil and a hill stay", () => {
  const on = (floor, changes) => dropped(0, 80, 0, world(80, floor,
    { "0,80,0": "dirt", ...changes }));
  assert.equal(on("oak_planks", { "0,81,0": "poppy" }), false);
  assert.equal(on("oak_planks", { "1,80,0": "dirt" }), false);
  assert.equal(on("dirt", {}), false);
});

test("on the street level soil on flat ground is dropped too", () => {
  const on = (changes) => dropped(0, 69, 0, world(69, "grass_block",
    { "0,69,0": "dirt", ...changes }));
  assert.equal(on({}), true);
  assert.equal(on({ "1,69,0": "stone" }), false, "beside something");
  assert.equal(on({ "1,69,0": "poppy" }), true, "beside a flower");
  assert.equal(on({ "1,68,0": "air" }), false, "at an edge");
});

test("nothing is said beside or above an unloaded block", () => {
  const on = (key) => dropped(0, 80, 0, world(80, "oak_planks",
    { "0,80,0": "dirt", [key]: undefined }));
  for (const key of ["0,81,0", "1,80,0", "0,79,0"]) {
    assert.equal(on(key), false, key);
  }
  assert.equal(dropped(0, 69, 0, world(69, "grass_block",
    { "0,69,0": "dirt", "1,68,0": undefined })), false, "ground beside it");
});

test("stations and soil right before or behind a door are found", () => {
  const door = { x: 0, y: 70, z: 0, facing: "south" };
  const at = (changes) => atDoors([door], world(70, "stone",
    { "0,70,0": "oak_door", ...changes }));
  assert.deepEqual(at({ "0,70,-1": "smoker", "0,70,1": "dirt" }),
    [{ x: 0, y: 70, z: 1, name: "dirt" },
      { x: 0, y: 70, z: -1, name: "smoker" }]);
  assert.deepEqual(at({ "1,70,0": "smoker", "0,70,2": "smoker" }), []);
  assert.deepEqual(at({ "0,70,1": "dirt", "0,71,1": "dirt" }), [],
    "a wall of earth");
  assert.deepEqual(at({ "0,70,1": "dirt", "0,70,0": "air" }), [],
    "no door there any more");
  assert.deepEqual(atDoors([{ ...door, facing: "east" }], world(70, "stone",
    { "0,70,0": "oak_door", "1,70,0": "loom", "-1,70,0": "smoker" }))
    .map(({ x, name }) => [x, name]), [[1, "loom"], [-1, "smoker"]]);
  const between = atDoors([door, { ...door, z: 2, facing: "north" }],
    world(70, "stone", { "0,70,0": "oak_door", "0,70,2": "oak_door",
      "0,70,1": "loom" }));
  assert.equal(between.length, 1, "between two doors, listed once");
  assert.deepEqual(atDoors([{ ...door, facing: undefined }],
    world(70, "stone", { "0,70,0": "oak_door" })), []);
});

test("a box is looked at chunk by chunk, each cell once", () => {
  assert.deepEqual(chunks({ x1: -3, z1: 5, x2: 17, z2: 9 }), [
    { x1: -3, z1: 5, x2: -1, z2: 9 }, { x1: 0, z1: 5, x2: 15, z2: 9 },
    { x1: 16, z1: 5, x2: 17, z2: 9 }]);
  assert.deepEqual(chunks({ x1: 1, z1: -2, x2: 2, z2: 16 }), [
    { x1: 1, z1: -2, x2: 2, z2: -1 }, { x1: 1, z1: 0, x2: 2, z2: 15 },
    { x1: 1, z1: 16, x2: 2, z2: 16 }]);
});
