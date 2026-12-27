const test = require("node:test");
const assert = require("node:assert/strict");
const { Routes } = require("../lib/routes");

// A 5x5 grid at y 69 with a roof (y 74) over the two columns next to the bot, like the cells beside a doorway.
function gridWithRoof() {
  const r = Object.create(Routes.prototype);
  const w = 5, h = 5;
  const y = new Int16Array(w * h).fill(69), cost = new Float32Array(w * h).fill(1);
  for (let z = 0; z < h; z++) for (const x of [1, 2]) y[z * w + x] = 74;
  for (let z = 0; z < h; z++) cost[z * w + 0] = 0;   // the bot's own column (the doorway and the wall) is not walkable
  r.grid = { x1: 0, x2: w - 1, z1: 0, z2: h - 1, w, h, y, cost };
  return r;
}

test("Routes - nearestWalkable prefers a cell at the bot's height over a closer roof", () => {
  const r = gridWithRoof();
  const cell = r.nearestWalkable(0, 2, 6, 69);
  assert.deepEqual(cell, { x: 3, z: 2 }, "the ground cell three blocks away, not the roof next to the bot");
});

test("Routes - nearestWalkable without a height keeps the nearest cell", () => {
  const r = gridWithRoof();
  const cell = r.nearestWalkable(0, 2, 6);
  assert.deepEqual(cell, { x: 1, z: 2 });
});

test("Routes - a wide spot has walkable ground on all sides", () => {
  const r = gridWithRoof();
  Object.assign(r.grid, { y: new Int16Array(25).fill(69) });
  r.grid.y[0 * 5 + 3] = 70;   // a step up is no wall
  const wide = () => r.nearestWalkable(1, 1, 6, 69, true);
  assert.deepEqual(r.nearestWalkable(1, 1, 6, 69), { x: 1, z: 1 });
  assert.deepEqual(wide(), { x: 2, z: 1 }, "not beside the wall");
  r.grid.y[0 * 5 + 1] = 71;
  assert.deepEqual(wide(), { x: 2, z: 2 }, "not beside a higher level");
  r.grid.y[0 * 5 + 1] = 67;
  assert.deepEqual(wide(), { x: 2, z: 2 }, "nor beside a drop");
  r.grid.cost.fill(0, 10, 15);
  assert.equal(wide(), null, "row 2 is a wall: no room anywhere");
});

test("Routes - no diagonal step past a corner at another height", () => {
  const r = Object.create(Routes.prototype);
  r.team = { behaviors: { walking: { waypointEvery: 6 } } };
  // 3x3 at y 69; both corners of the diagonal (0,0) -> (1,1) are a bench one block up: walkable, but not at this height
  const w = 3, h = 3, y = new Int16Array(w * h).fill(69), cost = new Float32Array(w * h).fill(1);
  y[0 * w + 1] = 70; y[1 * w + 0] = 70;
  r.grid = { x1: 0, x2: w - 1, z1: 0, z2: h - 1, w, h, y, cost };
  const p = r.plan({ x: 0, y: 69, z: 0 }, { x: 1, y: 69, z: 1 });
  assert.ok(p, "a plan exists");
  assert.ok(p.cells.length > 2, "it goes around (over the bench) instead of squeezing diagonally");
});

test("Routes - a wooden door is walkable in the grid, an iron door is not", () => {
  const r = Object.create(Routes.prototype);
  const world = (door) => (x, y, z) => {
    if (y === 68) return { name: "stone", boundingBox: "block" };
    if (y === 69 || y === 70) return { name: door, boundingBox: "block" };
    return { name: "stone_bricks", boundingBox: "block" };   // the wall above the door, then the roof
  };
  assert.equal(r.cellAt(world("oak_door"), 0, 0).y, 69, "through the oak door at floor level");
  assert.notEqual(r.cellAt(world("iron_door"), 0, 0).y, 69, "an iron door needs a button: not a way through");
});

test("Routes - the known routes are dropped only when a gate is new", () => {
  const routes = gridWithRoof();
  routes.team = { behaviors: { gates: [{ opening: [[0, 69, 2]] }] } };
  const known = { "1,2": [] };
  routes.cache = known;
  routes.markGates();
  assert.deepEqual(routes.cache, {});
  routes.cache = known;
  routes.markGates();
  assert.equal(routes.cache, known);
});

test("Routes - a flower is walked through; a flower pot, a fence and a "
  + "wall are neither walked through nor stepped on", () => {
  const routes = Object.create(Routes.prototype);
  const cellWith = (name, boundingBox = "block") => routes.cellAt((x, y) => {
    if (y > 69) return { name: "air", boundingBox: "empty" };
    return y < 69 ? { name: "stone", boundingBox: "block" }
      : { name, boundingBox };
  }, 0, 0);
  assert.equal(cellWith("cornflower", "empty").y, 69);
  assert.equal(cellWith("stone_bricks").y, 70);
  for (const name of ["flower_pot", "potted_cornflower", "oak_fence",
    "stone_brick_wall"]) {
    assert.equal(cellWith(name).cost, 0, name);
  }
});

test("Routes - groundAt takes the surveyed grid cell when the grid "
  + "covers x, z", () => {
  const routes = gridWithRoof();   // 5x5 grid, ground y 69, roof y 74 at x 1-2
  routes.team = { blockAt: () => ({ name: "air", boundingBox: "empty" }) };
  assert.equal(routes.groundAt(2, 2), 74, "the cell's own level, a roof over "
    + "the doorway columns");
  assert.equal(routes.groundAt(3, 2), 69, "a cell at ground level");
  assert.equal(routes.groundAt(99, 99), null, "outside the grid, and no "
    + "solid ground is visible");
});

test("Routes - groundAt outside the grid falls to the highest standable "
  + "block the team sees", () => {
  const routes = Object.create(Routes.prototype);
  routes.team = { blockAt: (x, y) => (y === 70 ? { name: "grass_block",
    boundingBox: "block" }
    : y === 71 || y === 72 ? { name: "air", boundingBox: "empty" }
      : { name: "stone", boundingBox: "block" }) };
  assert.equal(routes.groundAt(999, 999), 71, "the top standable level, not "
    + "the ground under it");
});

test("Routes - groundAt is null when no bot has the column loaded", () => {
  const routes = Object.create(Routes.prototype);
  routes.team = { blockAt: () => null };
  assert.equal(routes.groundAt(10, 10), null);
});

test("Routes - topStandable stands in grass, a snow layer or a flower, "
  + "like cellAt", () => {
  for (const cover of ["short_grass", "snow", "poppy"]) {
    const routes = Object.create(Routes.prototype);
    routes.team = { blockAt: (x, y) => (y >= 72
      ? { name: "air", boundingBox: "empty" }
      : y === 71 ? { name: cover, boundingBox: "empty" }
        : { name: "grass_block", boundingBox: "block" }) };
    assert.equal(routes.topStandable(0, 0), 71, cover);
  }
});

test("Routes - topStandable takes the surface, not a cave under it", () => {
  const routes = Object.create(Routes.prototype);
  routes.team = { blockAt: (x, y) => (y === 70 || y === 40 || y === 41
    ? { name: y === 70 ? "grass_block" : "cave_air",
      boundingBox: y === 70 ? "block" : "empty" }
    : y > 70 ? { name: "air", boundingBox: "empty" }
      : { name: "stone", boundingBox: "block" }) };
  assert.equal(routes.topStandable(0, 0), 71);
});

test("Routes - topStandable refuses a harmful surface (magma)", () => {
  const routes = Object.create(Routes.prototype);
  routes.team = { blockAt: (x, y) => (y >= 70
    ? { name: "air", boundingBox: "empty" }
    : { name: "magma_block", boundingBox: "block" }) };
  assert.equal(routes.topStandable(0, 0), null);
});

test("Routes - groundAt falls to topStandable for an unsurveyed cell", () => {
  const routes = gridWithRoof();
  routes.grid.y[2 * routes.grid.w + 3] = -999;
  routes.team = { blockAt: (x, y) => (y >= 80
    ? { name: "air", boundingBox: "empty" }
    : { name: "stone", boundingBox: "block" }) };
  assert.equal(routes.groundAt(3, 2), 80);
});
