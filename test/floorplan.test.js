const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const fp = require("../lib/floorplan");
const { Lessons } = require("../lib/lessons");

// A 12x12 two-storey box: ground floor y0 (feet y1), upper floor y6 (feet y7), a 2-wide flight going north at x 3-4.
function house({ blockFlight = false } = {}) {
  const cells = new Map();
  const set = (x, y, z, b) => cells.set(`${x},${y},${z}`, b);
  for (let x = 0; x <= 11; x++) for (let z = 0; z <= 11; z++) { set(x, 0, z, "minecraft:oak_planks"); set(x, 6, z, "minecraft:oak_planks"); set(x, 12, z, "minecraft:oak_planks"); }
  for (let y = 1; y <= 11; y++) for (let i = 0; i <= 11; i++) { set(i, y, 0, "minecraft:stone_bricks"); set(i, y, 11, "minecraft:stone_bricks"); set(0, y, i, "minecraft:stone_bricks"); set(11, y, i, "minecraft:stone_bricks"); }
  set(6, 1, 0, "minecraft:air"); set(6, 2, 0, "minecraft:air"); // door
  // flight: step k at (x, k, 8-k) for k=1..5 facing north, lands on the upper floor at z 2
  for (let k = 1; k <= 5; k++) for (const x of [3, 4]) set(x, k, 9 - k, "minecraft:oak_stairs[facing=north,half=bottom]");
  // opening in the upper floor over the flight (the top step is at z4; the landing at z3 keeps its floor).
  // blockFlight: the upper floor was laid right over the flight - the classic mistake
  if (!blockFlight) for (let z = 4; z <= 8; z++) for (const x of [3, 4]) set(x, 6, z, "minecraft:air");
  return cells;
}
const getter = (cells) => (x, y, z) => cells.get(`${x},${y},${z}`) ?? (y < 0 ? "minecraft:grass_block" : "air");
const BOX = { x1: -1, x2: 12, y1: -1, y2: 13, z1: -2, z2: 12 };
const DOOR = [{ x: 6, y: 1, z: -1 }];

test("floorplan - finds both floors and the stairs between them", () => {
  const cells = house();
  const plan = fp.analyze(getter(cells), BOX, { entrances: DOOR });
  const ys = plan.floors.map((f) => f.y);
  assert.ok(ys.includes(1) && ys.includes(7), `floors at feet y1 and y7, got ${ys}`);
  assert.ok(plan.floors.find((f) => f.y === 7).reached > 0, "upper floor reachable");
  assert.equal(plan.problems.filter((p) => p.kind === "blocked stair").length, 0);
  assert.ok(plan.stairways.some((s) => s.from === 1 && s.to === 7), "stairway y1 -> y7");
  const wps = fp.routeWaypoints(plan, { x: 6, y: 1, z: -1 }, { x: 9, y: 7, z: 3 });
  assert.ok(wps && wps.length >= 2, "indoor route has waypoints");
  assert.deepEqual(wps[wps.length - 1], { x: 9, y: 7, z: 3 });
});

test("floorplan - the floor above over the flight is reported and fixStairHeadroom carves it", () => {
  const cells = house({ blockFlight: true });
  const plan = fp.analyze(getter(cells), BOX, { entrances: DOOR });
  assert.ok(plan.problems.some((p) => p.kind === "blocked stair"), "blocked steps reported");
  assert.equal(plan.floors.find((f) => f.y === 7)?.reached ?? 0, 0, "upper floor unreachable");
  const n = fp.fixStairHeadroom(cells);
  assert.ok(n > 0, "carved head room");
  const again = fp.analyze(getter(cells), BOX, { entrances: DOOR });
  assert.equal(again.problems.filter((p) => p.kind === "blocked stair").length, 0);
  assert.ok(again.floors.find((f) => f.y === 7).reached > 0, "upper floor reachable after the fix");
});

test("floorplan - roof shingles are not a stair flight", () => {
  const cells = new Map();
  // a gable: rows of stairs climbing north with a second layer on top, over air (nobody can step onto the bottom one)
  for (let k = 0; k < 4; k++) for (let x = 0; x < 5; x++) {
    cells.set(`${x},${10 + k},${k}`, "minecraft:oak_stairs[facing=north,half=bottom]");
    cells.set(`${x},${11 + k},${k}`, "minecraft:oak_stairs[facing=north,half=bottom]");
  }
  assert.equal(fp.fixStairHeadroom(cells), 0, "roof untouched");
});

// house()'s flight is two runs, x 3 and x 4, of five steps each from the
// ground floor at z 9 to the upper floor's landing at z 3.
test("flights - each run of a 2-wide flight, with its landings", () => {
  const cells = house(), get = getter(cells);
  const runs = fp.flights(get, fp.flightSteps(get, BOX));
  assert.equal(runs.length, 2);
  const run = runs.find((flight) => flight.bottom.x === 3);
  assert.deepEqual([run.steps.length, run.bottom, run.top],
    [5, { x: 3, y: 1, z: 9 }, { x: 3, y: 7, z: 3 }]);
  // no floor one up past the top step: the landing is level with it
  cells.set("3,6,3", "minecraft:air");
  const level = fp.flights(get, fp.flightSteps(get, BOX))
    .find((flight) => flight.bottom.x === 3);
  assert.deepEqual(level.top, { x: 3, y: 6, z: 3 });
});

test("flightProblems - none on a walkable flight; each fault is named", () => {
  const cells = house(), get = getter(cells);
  const run = fp.flights(get, fp.flightSteps(get, BOX))
    .find((flight) => flight.bottom.x === 3);
  assert.deepEqual(fp.flightProblems(get, run), []);
  const faults = [["3,3,6", "minecraft:stone", /step at 3 3 6 is stone/],
    ["3,4,6", "minecraft:oak_planks", /3 3 6 has oak_planks 1 above it/],
    ["3,5,6", "minecraft:oak_planks", /3 3 6 has oak_planks 2 above it/],
    ["3,6,6", "minecraft:oak_planks", /3 3 6 has oak_planks 3 above it/],
    ["3,1,9", "minecraft:chest", /bottom of the stairs, 3 1 9/],
    ["3,2,9", "minecraft:chest", /bottom/],
    ["3,0,9", "minecraft:air", /bottom/],
    ["3,8,3", "minecraft:stone", /top of the stairs, 3 7 3/]];
  for (const [at, block, says] of faults) {
    const world = new Map(cells).set(at, block);
    assert.match(fp.flightProblems(getter(world), run).join("; "), says);
  }
});

test("schematics - Sponge varints and a vanilla structure file", async () => {
  const S = require("../lib/schematics");
  assert.deepEqual(S.varints([0x05, 0xac, 0x02]), [5, 300]);
  const nbt = require("prismarine-nbt");
  const root = nbt.comp({
    size: nbt.list(nbt.int([3, 2, 3])),
    palette: nbt.list(nbt.comp([{ Name: nbt.string("minecraft:cobblestone") }, { Name: nbt.string("minecraft:oak_stairs"), Properties: nbt.comp({ facing: nbt.string("north") }) }, { Name: nbt.string("minecraft:jigsaw") }])),
    blocks: nbt.list(nbt.comp([{ pos: nbt.list(nbt.int([0, 0, 0])), state: nbt.int(0) }, { pos: nbt.list(nbt.int([1, 1, 1])), state: nbt.int(1) }, { pos: nbt.list(nbt.int([2, 0, 2])), state: nbt.int(2) }])),
  });
  const buf = nbt.writeUncompressed(root);
  const raw = await S.parseBuffer(buf, ".nbt");
  const bp = S.toBlueprint(raw);
  assert.equal(bp.list.length, 2, "jigsaw dropped");
  assert.ok(bp.list.some((b) => b.block === "minecraft:oak_stairs[facing=north]"));
  assert.throws(() => S.toBlueprint({ size: [60, 5, 5], blocks: [] }), /too big/);
});

test("lessons - walk failures become hotspots, not model-written lessons", async () => {
  const L = new Lessons(null, "mock");
  await L.learn({ npc: null, type: "walk", label: "reach a spot at -54 69 30", reason: "no path" });
  await L.learn({ npc: null, type: "walk", label: "reach a spot at -55 69 31", reason: "no path" });
  assert.equal(L.data.lessons.length, 0, "no text lessons for walking");
  assert.equal(Object.values(L.data.hotspots)[0].count, 2, "nearby failures share a hotspot");
  assert.equal(L.data.stats.walk.failed, 2);
  assert.match(L.summary(), /hardest places to reach: -54 69 30/);
  // distill accepts the library factory the town context registers
  let upserts = 0;
  const lib = { get: () => null, upsert: async () => { upserts++; } };
  L.add({ type: "farm", text: "When the gate is shut, open it." }); L.add({ type: "farm", text: "When the gate is shut, open it!" }); L.add({ type: "farm", text: "When the gate is shut, open it." });
  assert.ok((await L.distill(() => lib)) > 0 && upserts === 1, "distill works with a factory");
});

test("bedSpot - a bed goes inside the house, against a wall, never outside or in front of the stairs", () => {
  const cells = house();
  const get = getter(cells);
  const spot = fp.bedSpot(get, { x: 6, y: 1, z: 6 });
  assert.ok(spot, "found a spot");
  for (const p of [spot.foot, spot.head]) {
    assert.ok(p.x >= 1 && p.x <= 10 && p.z >= 1 && p.z <= 10, `inside the walls: ${JSON.stringify(p)}`);
    assert.ok(p.y === 1 || p.y === 7, "on a floor");
    assert.ok(!(p.x >= 2 && p.x <= 5 && p.z >= 3 && p.z <= 9 && p.y === 1), "not at the stairs");
    assert.ok(!(Math.abs(p.x - 6) <= 2 && p.z <= 2), "not by the door");
  }
  // a roofless yard never gets a bed
  const yard = new Map();
  for (let x = 0; x <= 11; x++) for (let z = 0; z <= 11; z++) yard.set(`${x},0,${z}`, "minecraft:grass_block");
  assert.equal(fp.bedSpot(getter(yard), { x: 6, y: 1, z: 6 }), null, "no bed in the open");
});

// house() floors at y = 0, 6, 12; above y = 1, the y = 6 ceiling is y + 5.
test("bedSpot - ceiling in y+2..y+5, not y+6, not leaves-only", () => {
  const at = (roof, block = "minecraft:oak_planks") => {
    const cells = new Map([...house()].filter(([key]) =>
      key.split(",")[1] !== "6"));
    for (let x = 0; x <= 11; x++) for (let z = 0; z <= 11; z++) {
      cells.set(`${x},${roof},${z}`, block);
    }
    return fp.bedSpot(getter(cells), { x: 6, y: 1, z: 6 });
  };
  assert.ok(at(6), "roof at y + 5 counts");
  assert.ok(at(3), "roof at y + 2 counts");
  assert.equal(at(7), null, "roof at y + 6 does not");
  assert.equal(at(4, "minecraft:oak_leaves"), null, "leaves do not count");
  const canopy = new Map(house());
  for (let x = 1; x <= 10; x++) for (let z = 1; z <= 10; z++) {
    canopy.set(`${x},3,${z}`, "minecraft:oak_leaves");
  }
  assert.ok(fp.bedSpot(getter(canopy), { x: 6, y: 1, z: 6 }),
    "leaves under a solid roof still count");
});

test("groundDesign - lowers a lifted design, drops loose blocks and props up a ramp in mid-air", () => {
  const cells = new Map();
  const set = (x, y, z, b) => cells.set(`${x},${y},${z}`, b);
  for (let x = 0; x < 3; x++) for (let z = 0; z < 3; z++) set(x, 2, z, "minecraft:stone_bricks");   // a pad drawn 2 up
  set(9, 9, 9, "minecraft:lantern");                                                                 // touches nothing
  for (let s = 0; s < 8; s++) set(1, 2 + s, 3 + s, "minecraft:oak_stairs[facing=south]");          // a ramp off the pad's edge
  for (let s = 0; s < 8; s++) set(1, 3 + s, 3 + s, "minecraft:oak_planks");                         // stepped: joined by faces
  const g = fp.groundDesign(cells);
  assert.equal(g.lowered, 2);
  assert.equal(g.dropped, 1, "the loose lantern is dropped");
  assert.equal(cells.get("0,0,0"), "minecraft:stone_bricks", "the pad is on the ground now");
  assert.equal(cells.has("9,7,9"), false);
  // the ramp's top step (y 7 at z 10) is far from the pad: it gets a solid underside of planks
  assert.equal(cells.get("1,0,10"), "minecraft:oak_planks");
  // a step next to the pad stays a cantilever
  assert.equal(cells.has("1,0,4"), false);
  assert.ok(g.filled > 0);
});

test("foundationBlock - a solid block that matches the design", () => {
  assert.equal(fp.foundationBlock("minecraft:oak_stairs[facing=north]"), "minecraft:oak_planks");
  assert.equal(fp.foundationBlock("minecraft:stone_brick_slab[type=bottom]"), "minecraft:stone_bricks");
  assert.equal(fp.foundationBlock("minecraft:lantern"), "minecraft:stone_bricks");
  assert.equal(fp.foundationBlock("minecraft:iron_block"), "minecraft:iron_block");
});
