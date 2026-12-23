const test = require("node:test");
const assert = require("node:assert/strict");
const { tunnelFittings } = require("../lib/tunnel");

const WALL = { feet: true, head: true }, GAP = { feet: false, head: false };
const ROCK = { floor: true, 1: WALL, "-1": WALL };
const HOW = { direction: "west", lightEvery: 8, filler: "cobblestone" };

test("a cell in solid rock gets nothing, or only its rail", () => {
  assert.deepEqual(tunnelFittings(3, ROCK, HOW), []);
  assert.deepEqual(tunnelFittings(3, ROCK, { ...HOW, rails: true }),
    [[0, 0, "rail[shape=east_west]"]]);
  assert.deepEqual(tunnelFittings(3, ROCK,
    { ...HOW, direction: "east", rails: true }),
  [[0, 0, "rail[shape=east_west]"]]);
  assert.deepEqual(tunnelFittings(3, ROCK,
    { ...HOW, direction: "north", rails: true }),
  [[0, 0, "rail[shape=north_south]"]]);
});

test("every 10th rail but the first is powered from below; without rails "
  + "there is no redstone", () => {
  assert.deepEqual(tunnelFittings(10, ROCK, { ...HOW, rails: true }),
    [[0, -1, "redstone_block"],
      [0, 0, "powered_rail[shape=east_west,powered=true]"]]);
  assert.deepEqual(tunnelFittings(10, ROCK, HOW), []);
  // the station's stop, which its button powers
  assert.deepEqual(tunnelFittings(0, ROCK, { ...HOW, rails: true }),
    [[0, 1, "wall_torch[facing=south]"],
      [0, 0, "powered_rail[shape=east_west,powered=false]"]]);
});

test("in a cave the tunnel gets a floor, and fences on planks on each "
  + "open side", () => {
  const cave = { floor: false, 1: GAP, "-1": GAP };
  const fences = [[1, -1, "spruce_planks"], [1, 0, "spruce_fence"],
    [-1, -1, "spruce_planks"], [-1, 0, "spruce_fence"]];
  assert.deepEqual(tunnelFittings(3, cave, HOW),
    [[0, -1, "cobblestone"], ...fences]);
  // a side that is open at head level only needs no fence
  assert.deepEqual(tunnelFittings(3, { ...ROCK,
    1: { feet: true, head: false } }, HOW), []);
  // the redstone under a powered rail is the floor there
  assert.deepEqual(tunnelFittings(10, cave, { ...HOW, rails: true }),
    [[0, -1, "redstone_block"], ...fences,
      [0, 0, "powered_rail[shape=east_west,powered=true]"]]);
});

test("a light hangs on a wall that holds it, on either side, else a "
  + "lantern stands beside the tunnel", () => {
  const lights = (solid, direction = "west") => tunnelFittings(8, solid,
    { ...HOW, direction }).filter(([, , block]) => /torch|lantern/
    .test(block));
  const torch = (facing) => [[0, 1, `wall_torch[facing=${facing}]`]];
  const left = { ...ROCK, "-1": GAP }, right = { ...ROCK, 1: GAP };
  const step = { ...ROCK, 1: { feet: true, head: false } };
  assert.deepEqual(lights(left), torch("south"));
  assert.deepEqual(lights(right), torch("north"));
  assert.deepEqual(lights(step), torch("north"));
  assert.deepEqual(lights(left, "east"), torch("north"));
  assert.deepEqual(lights(left, "north"), torch("east"));
  assert.deepEqual(lights(left, "south"), torch("west"));
  assert.deepEqual(lights({ floor: true, 1: GAP, "-1": GAP }),
    [[1, 1, "lantern"]]);
});
