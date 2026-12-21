const test = require("node:test");
const assert = require("node:assert/strict");
const { floating } = require("../lib/floatingdecor");

// A small world: air everywhere, the blocks in cells ("x,y,z": name, or
// [name, properties, solid]), and nothing loaded at y 80 or higher.
function world(cells) {
  return (x, y, z) => {
    if (y >= 80) return undefined;
    const cell = cells[`${x},${y},${z}`] ?? "air";
    const [name, properties = {}, solid] = [].concat(cell);
    return { name, properties, solid };
  };
}
const why = (cells) => floating(0, 70, 0, world(cells))?.reason ?? null;
const hanging = ["lantern", { hanging: true }];
const standing = ["soul_lantern", { hanging: false }];
const chain = ["iron_chain", { axis: "y" }];

test("a lantern needs a block over it when it hangs, and under it when it "
  + "stands", () => {
  assert.equal(why({ "0,70,0": hanging }), "hangs from nothing");
  assert.equal(why({ "0,70,0": hanging, "0,71,0": "stone" }), null);
  assert.equal(why({ "0,70,0": standing }), "stands on nothing");
  assert.equal(why({ "0,70,0": standing, "0,69,0": "oak_fence" }), null);
  // as block state strings
  const state = (hang) => ["lantern", { hanging: hang }];
  assert.equal(why({ "0,70,0": state("false"), "0,71,0": "stone" }),
    "stands on nothing");
  assert.equal(why({ "0,70,0": state("true"), "0,69,0": "stone" }),
    "hangs from nothing");
});

test("a lantern on a chain is held as far as the chain run is", () => {
  const run = { "0,70,0": hanging, "0,71,0": chain, "0,72,0": chain };
  assert.equal(why(run), "hangs from nothing");
  assert.equal(why({ ...run, "0,73,0": "oak_planks" }), null);
});

test("a chain is held at either end of its run", () => {
  const run = { "0,70,0": chain, "0,71,0": chain };
  assert.equal(why(run), "is held at neither end of its run");
  assert.equal(why({ ...run, "0,72,0": "stone" }), null);
  assert.equal(why({ ...run, "0,69,0": "stone" }), null);
  // checked from the top, the run is followed down
  const top = (cells) => floating(0, 72, 0, world(cells))?.reason ?? null;
  assert.equal(top({ ...run, "0,72,0": chain }),
    "is held at neither end of its run");
  assert.equal(top({ ...run, "0,72,0": chain, "0,69,0": "stone" }), null);
  // a lantern hangs from a chain, it does not hold it
  assert.equal(why({ ...run, "0,69,0": hanging }),
    "is held at neither end of its run");
});

test("a chain's run follows its axis, y when it has none", () => {
  assert.equal(why({ "0,70,0": "chain", "0,71,0": "stone" }), null);
  assert.equal(why({ "0,70,0": hanging, "0,71,0": "chain",
    "0,72,0": "stone" }), null);
  assert.equal(why({ "0,70,0": ["chain", { axis: "z" }], "0,70,1": "stone" }),
    null);
  const side = { "0,70,0": ["chain", { axis: "x" }], "1,70,0": "stone" };
  assert.equal(why(side), null);
  assert.equal(why({ ...side, "0,69,0": "stone", "1,70,0": "air" }),
    "is held at neither end of its run");
});

test("a rod is held by the block behind it", () => {
  assert.equal(why({ "0,70,0": "end_rod", "0,69,0": "stone" }), null);
  const rod = (facing) => ["end_rod", { facing }];
  assert.equal(why({ "0,70,0": rod("up") }), "is fixed to nothing");
  assert.equal(why({ "0,70,0": rod("up"), "0,69,0": "stone" }), null);
  assert.equal(why({ "0,70,0": rod("down"), "0,71,0": "stone" }), null);
  const east = { "0,70,0": ["lightning_rod", { facing: "east" }] };
  assert.equal(why({ ...east, "-1,70,0": "stone" }), null);
  assert.equal(why({ ...east, "1,70,0": "stone" }), "is fixed to nothing");
});

test("a lamp floats when no side holds it", () => {
  for (const lamp of ["redstone_lamp", "pearlescent_froglight",
    "waxed_copper_bulb", "sea_lantern", "glowstone"]) {
    assert.equal(why({ "0,70,0": lamp }), "touches nothing");
    assert.equal(why({ "0,70,0": lamp, "0,70,1": "stone" }), null);
  }
  // a lantern or a chain held by nothing does not hold it either
  const lamp = { "0,70,0": "sea_lantern", "0,71,0": "copper_chain" };
  assert.equal(why({ ...lamp, "0,69,0": hanging }), "touches nothing");
  assert.equal(why(lamp), "touches nothing");
  assert.equal(why({ ...lamp, "0,72,0": "stone" }), null);
});

test("other blocks are never reported", () => {
  assert.equal(why({ "0,70,0": "torch" }), null);
  assert.equal(why({ "0,70,0": "jack_o_lantern" }), null);
});

test("a chain across the way is held at either end of its run", () => {
  const across = { "0,71,0": ["chain", { axis: "x" }], "1,71,0": "stone" };
  assert.equal(why({ "0,70,0": hanging, ...across }), null);
  assert.equal(why({ "0,70,0": chain, ...across }), null);
  assert.equal(why({ "0,70,0": hanging, ...across, "1,71,0": "air",
    "0,72,0": "stone" }), "hangs from nothing");
  const west = { "0,70,0": hanging, ...across, "1,71,0": "air" };
  assert.equal(why({ ...west, "-1,71,0": "stone" }), null);
  // a second chain across is not followed, at either end
  assert.equal(why({ ...west, "-1,71,0": ["chain", { axis: "z" }] }), null);
  assert.equal(why({ "0,70,0": hanging, ...across,
    "1,71,0": ["chain", { axis: "z" }] }), null);
  // a run of two across, held past its east or its west end
  const eastRun = { "0,70,0": hanging, "0,71,0": ["chain", { axis: "x" }],
    "1,71,0": ["chain", { axis: "x" }] };
  assert.equal(why({ ...eastRun, "2,71,0": "stone" }), null);
  assert.equal(why({ "0,70,0": hanging, "0,71,0": ["chain", { axis: "x" }],
    "-1,71,0": ["chain", { axis: "x" }], "-2,71,0": "stone" }), null);
});

test("a chain run of more than 64 is not known to float", () => {
  // a chain run from y 71 to top, air around it
  const run = (top) => (x, y, z) =>
    ({ name: !x && !z && y > 70 && y <= top ? "chain" : "air" });
  assert.equal(floating(0, 71, 0, run(134))?.reason,
    "is held at neither end of its run");
  assert.equal(floating(0, 71, 0, run(135)), null);
});

test("a decoration whose support is unloaded is not reported", () => {
  const unloaded = world({ "0,79,0": hanging, "3,79,0": "redstone_lamp",
    "6,79,0": chain });
  for (const x of [0, 3, 6]) assert.equal(floating(x, 79, 0, unloaded), null);
  assert.equal(floating(0, 85, 0, unloaded), null);
  const rod = world({ "0,79,0": ["end_rod", { facing: "down" }] });
  assert.equal(floating(0, 79, 0, rod), null);
  const lantern = world({ "0,70,0": standing });
  const low = (x, y, z) => (y < 70 ? undefined : lantern(x, y, z));
  assert.equal(floating(0, 70, 0, low), null);
});

test("a finding names the block and where it is", () => {
  const cells = { "0,70,0": ["copper_lantern", { hanging: true }],
    "0,71,0": "light" };
  assert.deepEqual(floating(0, 70, 0, world(cells)), { x: 0, y: 70, z: 0,
    block: "copper_lantern", reason: "hangs from nothing", fix: "remove" });
});

test("a hanging lantern gets chains up to a block 2-4 over it", () => {
  const lamp = { "0,70,0": hanging };
  const fix = (cells) => {
    const { fix: how, chains } = floating(0, 70, 0, world(cells));
    return how === "chain" ? chains : how;
  };
  assert.equal(fix({ ...lamp, "0,72,0": "stone" }), 1);
  assert.equal(fix({ ...lamp, "0,74,0": "stone" }), 3);
  assert.equal(fix({ ...lamp, "0,75,0": "stone" }), "remove");
  assert.equal(fix({ ...lamp, "0,72,0": chain }), "remove");
  assert.equal(fix({ ...lamp, "0,72,0": chain, "0,73,0": "stone" }), 1);
  assert.equal(fix({ ...lamp, "0,72,0": ["chain", { axis: "x" }],
    "1,72,0": "stone" }), 1);
  assert.equal(fix({ ...lamp, "0,72,0": ["chain", { axis: "x" }],
    "-1,72,0": "stone" }), 1);
  // a chain over it whose hold is not known: past a second turn, or a
  // run of more than 64
  assert.equal(fix({ ...lamp, "0,72,0": chain,
    "0,73,0": ["chain", { axis: "x" }],
    "1,73,0": ["chain", { axis: "z" }] }), "remove");
  const tall = world(lamp);
  const { fix: tallFix } = floating(0, 70, 0, (x, y, z) =>
    (!x && !z && y >= 72 && y <= 136 ? { name: "chain" } : tall(x, y, z)));
  assert.equal(tallFix, "remove");
  assert.equal(fix({ ...lamp, "0,72,0": ["end_rod", { facing: "up" }] }),
    "remove");
  assert.equal(fix({ ...lamp, "0,71,0": hanging, "0,72,0": "stone" }),
    "remove");
  assert.equal(fix({ "0,70,0": standing, "0,72,0": "stone" }), "remove");
  // nothing known to hang from
  assert.equal(floating(0, 77, 0, world({ "0,77,0": hanging })).fix,
    "remove");
});

test("a lantern with a block on its other side is turned to it", () => {
  const flip = (cells) => {
    const { fix: how, set } = floating(0, 70, 0, world(cells));
    return how === "flip" ? set : how;
  };
  const wet = ["soul_lantern", { hanging: false, waterlogged: true }];
  assert.equal(flip({ "0,70,0": wet, "0,71,0": "smooth_quartz" }),
    "minecraft:soul_lantern[hanging=true,waterlogged=true]");
  assert.equal(flip({ "0,70,0": hanging, "0,69,0": "stone" }),
    "minecraft:lantern[hanging=false]");
  assert.equal(flip({ "0,70,0": hanging, "0,69,0": chain,
    "0,68,0": "stone" }), "minecraft:lantern[hanging=false]");
  // flipping beats chains; a chain run that holds counts as a block
  assert.equal(flip({ "0,70,0": hanging, "0,69,0": "stone",
    "0,72,0": "stone" }), "minecraft:lantern[hanging=false]");
  assert.equal(flip({ "0,70,0": standing, "0,71,0": chain,
    "0,72,0": "stone" }), "minecraft:soul_lantern[hanging=true]");
  // neither side holds, or the other side is not known
  assert.equal(flip({ "0,70,0": standing }), "remove");
  assert.equal(flip({ "0,70,0": standing, "0,71,0": hanging }), "remove");
  assert.equal(floating(0, 79, 0, world({ "0,79,0": standing })).fix,
    "remove");
  // water, and a rod that floats itself, carry neither lantern nor chain
  for (const weak of [["water", {}, false], ["end_rod", { facing: "up" }]]) {
    const rod = weak[0] === "end_rod" ? { facing: "down" } : {};
    assert.equal(flip({ "0,70,0": hanging, "0,69,0": weak }), "remove");
    assert.equal(flip({ "0,70,0": hanging, "0,72,0": weak }), "remove");
    assert.equal(flip({ "0,70,0": standing,
      "0,71,0": [weak[0], rod, weak[2]] }), "remove");
  }
});
