const test = require("node:test");
const assert = require("node:assert/strict");
const { constructionMethods, buildStyle } = require("../lib/construction");

// a builder whose moves are recorded; scaffold and walk say how the
// climb and the walk end: true, false or "throw"
function builder({ scaffold = true, walk = true, fly = true } = {}) {
  const calls = [];
  const outcome = (value) => (value === "throw"
    ? Promise.reject(new Error("blocked")) : Promise.resolve(value));
  return {
    calls,
    bot: {
      creative: {
        stopFlying: () => calls.push("stop"),
        startFlying: () => calls.push("start"),
        flyTo: (point) => {
          calls.push(`fly ${point.x} ${point.y} ${point.z}`);
          return fly ? Promise.resolve() : Promise.reject(new Error("no"));
        },
      },
    },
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

test("a high layer is reached up the scaffold, without flying", async () => {
  const stub = builder();
  assert.equal(await reach(stub, 3), "scaffold");
  assert.deepEqual(stub.calls, ["climb 97 198 70"]);
});

test("a low layer is reached on foot at the next corner", async () => {
  const stub = builder();
  assert.equal(await reach(stub, 2), "walked");
  assert.deepEqual(stub.calls, ["stop", "walk 109.5 64 204.5"]);
});

test("the builder flies when the climb or the walk fails", async () => {
  for (const [layerY, options] of [[5, { scaffold: false }],
    [5, { scaffold: "throw" }],
    [0, { walk: false }], [0, { walk: "throw" }]]) {
    const stub = builder(options);
    assert.equal(await reach(stub, layerY), "flew",
      JSON.stringify(options));
    assert.deepEqual(stub.calls.slice(-2), ["start", "fly 109.5 70 204.5"]);
  }
});

test("on water a low layer is flown to, never walked", async () => {
  const stub = builder();
  assert.equal(await reach(stub, 0, true), "flew");
  assert.deepEqual(stub.calls, ["start", "fly 109.5 70 204.5"]);
});

test("on water a high layer still goes up the scaffold", async () => {
  const stub = builder();
  assert.equal(await reach(stub, 3, true), "scaffold");
  assert.deepEqual(stub.calls, ["climb 97 198 70"]);
});

test("a failed flight is caught", async () => {
  const stub = builder({ walk: false, fly: false });
  assert.equal(await reach(stub, 0), "flew");
});

test("a build task's blueprint: a house style, the best match, the medieval "
  + "house, or none for a machine", () => {
  assert.equal(buildStyle("small_cabin", "by the auto smelter"), "small_cabin");
  assert.match(buildStyle("desert", "desert farm"), /^desert_farm_/);
  assert.match(buildStyle("desert_temple_1"), /^desert_temple_1$/);
  assert.equal(buildStyle(undefined, undefined), "medieval_house");
  assert.equal(buildStyle("sugar", "sugar cane piston farm"), null);
});
