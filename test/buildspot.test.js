const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { constructionMethods, buildStyle } = require("../lib/construction");
const { setGlobalContext } = require("../lib/context");

// a builder whose moves are recorded; scaffold and walk say how the
// climb and the walk end: true, false or "throw"
function builder({ scaffold = true, walk = true } = {}) {
  const calls = [];
  const outcome = (value) => (value === "throw"
    ? Promise.reject(new Error("blocked")) : Promise.resolve(value));
  return {
    calls,
    hopToGround: async (x, z) => calls.push(`hop ${x} ${z}`),
    climbScaffold: (x, z, feetY) => {
      calls.push(`climb ${x} ${z} ${feetY}`);
      return outcome(scaffold);
    },
    tryGoto: (point) => {
      calls.push(`walk ${point.x} ${point.y} ${point.z}`);
      return outcome(walk);
    },
  };
}
const SITE = { x: 100, y: 64, z: 200 };
const CORNERS = [[-3, -2], [9, -2], [9, 4], [-3, 4]];
const reach = (stub, layerY, onWater) => constructionMethods.reachBuildSpot
  .call(stub, SITE, CORNERS[0], CORNERS[2], layerY, 70, onWater);

test("a high layer is reached up the scaffold", async () => {
  const stub = builder();
  assert.equal(await reach(stub, 3), "scaffold");
  assert.deepEqual(stub.calls, ["climb 97 198 70"]);
});

test("a low layer is reached on foot at the next corner", async () => {
  const stub = builder();
  assert.equal(await reach(stub, 2), "walked");
  assert.deepEqual(stub.calls, ["walk 109.5 64 204.5"]);
});

test("the builder hops to the ground at the corner when the climb or the "
  + "walk fails", async () => {
  for (const [layerY, options, onWater] of [[5, { scaffold: false }],
    [5, { scaffold: "throw" }], [0, { scaffold: false }, true],
    [0, { walk: false }], [0, { walk: "throw" }]]) {
    const stub = builder(options);
    assert.equal(await reach(stub, layerY, onWater), "hopped",
      JSON.stringify(options));
    assert.equal(stub.calls.length, 2);
    assert.equal(stub.calls[1], "hop 109 204");
  }
});

test("a failed hop is caught", async () => {
  const stub = builder({ walk: false });
  stub.hopToGround = async () => { throw new Error("no answer"); };
  assert.equal(await reach(stub, 0), "hopped");
});

test("on water every layer is reached up the scaffold", async () => {
  for (const layerY of [0, 3]) {
    const stub = builder();
    assert.equal(await reach(stub, layerY, true), "scaffold");
    assert.deepEqual(stub.calls, ["climb 97 198 70"]);
  }
});

// It finds mineflayer's flight calls only. A tp into the air is not found,
// as its height is a number like any other.
test("no file in lib/ calls mineflayer's creative flight", () => {
  const lib = path.join(__dirname, "..", "lib");
  assert.ok(fs.existsSync(path.join(lib, "construction.js")));
  for (const file of fs.readdirSync(lib, { recursive: true })) {
    if (!file.endsWith(".js")) continue;
    assert.doesNotMatch(fs.readFileSync(path.join(lib, file), "utf8"),
      /\b(startFlying|flyTo|creative\.fly)\b/, file);
  }
});

test("a build task's blueprint: a house style, the best match, the medieval "
  + "house, or none for a machine", () => {
  assert.equal(buildStyle("small_cabin", "by the auto smelter"), "small_cabin");
  assert.match(buildStyle("desert", "desert farm"), /^desert_farm_/);
  assert.equal(buildStyle("desert_temple_2", "desert_temple_2"),
    "desert_temple_2");
  assert.equal(buildStyle(undefined, undefined), "medieval_house");
  assert.equal(buildStyle("sugar", "sugar cane piston farm"), null);
});

const land = { city: [] };
setGlobalContext({ state: {}, behaviors: { land, walls: {
  outer: [[-20, -20], [20, -20], [20, 20], [-20, 20]] } } });
// Returns the site (or null) for a 3x3 build centred on at over ground name.
const siteAt = (name, at) => constructionMethods.findSiteNear.call(
  { bot: { blockAt: ({ y }) => ({ name: y > 68 ? "air" : name }) } },
  { minX: 0, maxX: 2, minZ: 0, maxZ: 2, maxY: 2 }, at, false, 0);

test("inside the outer wall no build takes a street or reaches past", () => {
  assert.equal(siteAt("polished_andesite", { x: 15, z: 0 }), null);
  assert.ok(siteAt("polished_andesite", { x: 30, z: 0 }));
  assert.ok(siteAt("grass_block", { x: 18, z: 0 }));
  assert.equal(siteAt("grass_block", { x: 19, z: 0 }), null);
});

const box = { x1: -9, x2: 9, z1: -9, z2: 9 };

test("an area's named ground is buildable inside that area only", () => {
  land.city = [{ x1: -30, x2: 30, z1: -30, z2: 30 },
    { ...box, ground: ["light_gray_concrete"] }];
  for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    assert.ok(siteAt("light_gray_concrete", { x: 7 * x, z: 7 * z }));
    assert.equal(siteAt("light_gray_concrete", { x: 8 * x, z: 8 * z }), null);
  }
  assert.equal(siteAt("polished_andesite", { x: 0, z: 0 }), null);
});

test("an area's named ground wins over the inside-wall street rule", () => {
  land.city = [{ ...box, ground: ["polished_andesite"] }];
  assert.ok(siteAt("polished_andesite", { x: 0, z: 0 }));
});
