const test = require("node:test");
const assert = require("node:assert/strict");
const lampposts = require("../lib/lampposts");

const { POST, postSpot, farEnough, clearOfPosts } = lampposts;

// A small world: ground at y 68 (grass, or what ground() says), a road
// of road blocks along z 0, the lantern being replaced at 3 69 2 and at
// 3 69 0, air above, and the blocks in extra.
function world({
  ground = () => "grass_block", road = "dirt_path", extra = {},
} = {}) {
  const lanterns = new Set(["3,69,2", "3,69,0"]);
  return (x, y, z) => {
    const key = `${x},${y},${z}`;
    if (key in extra) return extra[key];
    if (lanterns.has(key)) return "lantern";
    if (y === 68) return z === 0 ? road : ground(x, z);
    return "air";
  };
}
const noMap = () => false;
const light = (x, z) => ({ x, y: 69, z });

test("the post is a redstone lamp under an inverted daylight sensor", () => {
  assert.deepEqual(POST, [
    "minecraft:dark_oak_fence",
    "minecraft:dark_oak_fence",
    "minecraft:redstone_lamp",
    "minecraft:daylight_detector[inverted=true]",
  ]);
});

test("a light off the road keeps its place", () => {
  assert.deepEqual(postSpot(light(3, 2), noMap, world()), { x: 3, z: 2 });
});

test("a light off the road needs air in the three blocks over it", () => {
  for (const height of [70, 71, 72]) {
    const roof = world({ extra: { [`3,${height},2`]: "oak_planks" } });
    assert.equal(postSpot(light(3, 2), noMap, roof), null, String(height));
  }
  const high = world({ extra: { "3,73,2": "oak_planks" } });
  assert.deepEqual(postSpot(light(3, 2), noMap, high), { x: 3, z: 2 });
});

test("a light on paving moves to the verge beside it", () => {
  const paving = ["dirt_path", "stone_bricks", "polished_andesite",
    "cobblestone", "smooth_stone_slab", "stone_brick_stairs", "gravel"];
  for (const road of paving) {
    assert.deepEqual(postSpot(light(3, 0), noMap, world({ road })),
      { x: 3, z: 1 }, road);
  }
});

test("a mapped path counts as road whatever its ground", () => {
  const mapped = (x, z) => z === 2;
  assert.deepEqual(postSpot(light(3, 2), mapped, world()), { x: 3, z: 3 });
});

test("a moved post needs air from the ground up", () => {
  for (const height of [69, 70, 71, 72]) {
    const blocked = {};
    for (const [x, z] of [[4, 0], [2, 0], [3, 1], [3, -1]]) {
      blocked[`${x},${height},${z}`] = "oak_fence";
    }
    assert.equal(postSpot(light(3, 0), noMap, world({ extra: blocked })),
      null, String(height));
  }
});

test("no verge means no post", () => {
  const paved = world({ ground: () => "stone_bricks" });
  assert.equal(postSpot(light(3, 0), noMap, paved), null);
  const wet = world({ ground: () => "water" });
  assert.equal(postSpot(light(3, 0), noMap, wet), null);
});

test("unknown ground means no post", () => {
  const unloaded = (x, y, z) => (y === 68 ? undefined : "air");
  assert.equal(postSpot(light(3, 2), noMap, unloaded), null);
});

test("posts built in the same run keep their distance", () => {
  const origin = { x: 0, z: 0 };
  const post = (x, z, y = 69) => ({ x, y, z });
  assert.equal(farEnough(origin, 69, [post(11, 0)]), false);
  assert.equal(farEnough(origin, 69, [post(12, 0)]), true);
  assert.equal(farEnough(origin, 69, [post(8, 8)]), false);
  assert.equal(farEnough(origin, 69, [post(9, 8)]), true);
  assert.equal(farEnough(origin, 69, [post(30, 0), post(5, 5)]), false);
  assert.equal(farEnough(origin, 69, []), true);
  // a block of slack for a spot that may still move
  assert.equal(farEnough(origin, 69, [post(11, 0)], 1), true);
  assert.equal(farEnough(origin, 69, [post(10.9, 0)], 1), false);
});

test("a post more than 4 blocks higher or lower does not count", () => {
  const origin = { x: 0, z: 0 };
  assert.equal(farEnough(origin, 69, [{ x: 0, y: 73, z: 0 }]), false);
  assert.equal(farEnough(origin, 69, [{ x: 0, y: 65, z: 0 }]), false);
  assert.equal(farEnough(origin, 69, [{ x: 0, y: 74, z: 0 }]), true);
  assert.equal(farEnough(origin, 69, [{ x: 0, y: 64, z: 0 }]), true);
});

test("a post standing closer than 12 blocks stops a new one", () => {
  const spot = { x: 0, z: 0 };
  // the new lamp would be at y 71; lamps 4 blocks under or over count
  const nightLamp = (at) => {
    const [x, y, z] = at.split(",").map(Number);
    return { [at]: "redstone_lamp",
      [`${x},${y + 1},${z}`]: "daylight_detector" };
  };
  for (const lamp of ["11,71,0", "0,67,-11", "-8,75,8"]) {
    const near = world({ extra: nightLamp(lamp) });
    assert.equal(clearOfPosts(spot, 69, near), false, lamp);
  }
  for (const lamp of ["12,71,0", "9,71,8", "3,66,3", "3,76,3"]) {
    const far = world({ extra: nightLamp(lamp) });
    assert.equal(clearOfPosts(spot, 69, far), true, lamp);
  }
});

test("a redstone lamp with no daylight sensor is no post", () => {
  const indoor = world({ extra: { "11,71,0": "redstone_lamp" } });
  assert.equal(clearOfPosts({ x: 0, z: 0 }, 69, indoor), true);
});

test("an older lantern post counts, on fences or walls", () => {
  const spot = { x: 0, z: 0 };
  const old = world({ extra: {
    "11,69,0": "spruce_fence", "11,70,0": "spruce_fence", "11,71,0": "lantern",
  } });
  assert.equal(clearOfPosts(spot, 69, old), false);
  const soul = world({ extra: { "11,69,0": "stone_brick_wall",
    "11,70,0": "stone_brick_wall", "11,71,0": "soul_lantern" } });
  assert.equal(clearOfPosts(spot, 69, soul), false);
});

test("a railing lantern on one fence is no post", () => {
  const railing = world({ extra: { "11,69,0": "stone_bricks",
    "11,70,0": "oak_fence", "11,71,0": "lantern" } });
  assert.equal(clearOfPosts({ x: 0, z: 0 }, 69, railing), true);
});

test("a lone lantern or a fence rail is no post", () => {
  const spot = { x: 0, z: 0 };
  const lone = world({ extra: { "11,71,0": "lantern" } });
  assert.equal(clearOfPosts(spot, 69, lone), true);
  const rail = world({
    extra: { "11,69,0": "oak_fence", "11,70,0": "oak_fence" },
  });
  assert.equal(clearOfPosts(spot, 69, rail), true);
});

test("a lantern over an unloaded block means no post", () => {
  const spot = { x: 0, z: 0 };
  const below = (extra, unknownY) => {
    const base = world({ extra });
    return (x, y, z) => (x === 11 && y === unknownY && z === 0
      ? undefined : base(x, y, z));
  };
  assert.equal(clearOfPosts(spot, 69, below({ "11,67,0": "lantern" }, 66)),
    false);
  // at the foot of the height window: two blocks down is outside it
  assert.equal(clearOfPosts(spot, 69, below({ "11,68,0": "lantern",
    "11,67,0": "oak_fence" }, 66)), false, "two blocks down");
  // only a lantern is looked under: no other block, no other lantern
  for (const block of ["air", "sea_lantern", "jack_o_lantern"]) {
    assert.equal(clearOfPosts(spot, 69, below({ "11,67,0": block }, 66)),
      true, block);
  }
});

test("an unloaded cell near the spot means no post", () => {
  const unknown = (x, y, z) => (x === 5 ? undefined : world()(x, y, z));
  assert.equal(clearOfPosts({ x: 0, z: 0 }, 69, unknown), false);
});

test("a redstone lamp under an unloaded block means no post", () => {
  // at the top of the height window: the block over it is outside it
  const base = world({ extra: { "11,75,0": "redstone_lamp" } });
  const unknownAbove = (x, y, z) => (x === 11 && y === 76 && z === 0
    ? undefined : base(x, y, z));
  assert.equal(clearOfPosts({ x: 0, z: 0 }, 69, unknownAbove), false);
});
