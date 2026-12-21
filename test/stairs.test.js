const test = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");

const logged = [];
// lib/core.js needs the live secrets: a stub takes its place in the
// module cache
require.cache[require.resolve("../lib/core")] = { exports: new Proxy(
  { withTimeout: (promise) => promise,
    log: (_, line) => logged.push(line) },
  { get: (target, key) => target[key] ?? (() => {}) }) };
const { constructionMethods } = require("../lib/construction");

// A design with a floor at y 0 and three steps climbing north from z 5 to
// a block at 1 3 2, built at 100 70 200: the flight's bottom landing is
// 101 71 206 and its top landing 101 74 202. wide: a second run at x 0.
const site = { x: 100, y: 70, z: 200 };
function design(wide) {
  const list = [];
  for (let x = 0; x <= 2; x++) for (let z = 0; z <= 6; z++) {
    list.push({ x, y: 0, z, block: "minecraft:stone" });
  }
  for (const x of wide ? [0, 1] : [1]) {
    list.push({ x, y: 3, z: 2, block: "minecraft:stone" });
    for (let k = 1; k <= 3; k++) {
      list.push({ x, y: k, z: 6 - k,
        block: "minecraft:oak_stairs[facing=north]" });
    }
  }
  return { list, minX: 0, maxX: 2, minZ: 0, maxZ: 6 };
}
const cellsAt = (x) => [[x, 70, 206], [x, 71, 205], [x, 72, 204],
  [x, 73, 203], [x, 73, 202]];
const cells = cellsAt(101);

// A builder at `at` in the built world plus extra blocks (null: not
// loaded) that checks the stairs (seen.writes lists any path cells or
// project saves it makes, which a check never should); climbs says how
// each climb ends, and each climb leaves the builder at climbEnd when given;
// stops: the first climb fails because the builder was stopped; stopped:
// it was stopped before the check. without: design cells left out of the
// blueprint but still built.
async function check({ wide = false, extra = {}, climbs = true,
  at = [100, 71, 200], climbEnd,
  without = [], stops = false, stopped = false } = {}) {
  const blueprint = design(wide);
  const world = new Map(blueprint.list.map((block) => [
    `${site.x + block.x},${site.y + block.y},${site.z + block.z}`,
    block.block.replace(/^minecraft:|\[.*$/g, "")]));
  for (const [where, block] of Object.entries(extra)) world.set(where, block);
  blueprint.list = blueprint.list.filter((block) =>
    !without.includes(`${block.x},${block.y},${block.z}`));
  const seen = { spots: [], work: [], todo: [], writes: [], climbed: [] };
  const position = new Vec3(...at);
  const npc = {
    name: "Builder", cancel: stopped,
    bot: { entity: { position },
      blockAt: (point) => {
        const name = world.get(`${point.x},${point.y},${point.z}`);
        return name === null ? null : { name: name ?? "air" };
      } },
    climbFlight: async (via) => {
      seen.climbed.push(via);
      if (climbEnd) position.set(...climbEnd);
      if (stops) npc.cancel = true;
      return climbs && !stops;
    },
    ctx: { team: { addWork: (entry) => seen.work.push(entry) },
      lessons: { hotspot: (spot) => seen.spots.push(spot) },
      todo: { add: (text) => seen.todo.push(text) },
      works: { addPathCells: async (added) => seen.writes.push(added),
        save: () => seen.writes.push("save") } },
  };
  logged.length = 0;
  await constructionMethods.checkStairs.call(npc, blueprint, site, "tower");
  return { seen };
}

test("checkStairs - a flight the builder climbs is logged only", async () => {
  const { seen } = await check();
  assert.deepEqual([seen.climbed, seen.writes, seen.work, seen.spots,
    seen.todo, logged], [[cells], [], [], [], [],
    ["tower: climbed the stairs at 101 71 206"]]);
});

test("checkStairs - a blocked, unloaded or unclimbable flight is a hotspot, "
  + "not work or a to-do, and the next flight is still checked", async () => {
  for (const [setup, result] of [
    [{ extra: { "101,74,204": "stone" } },
      "the step at 101 72 204 has stone 2 above it"],
    [{ extra: { "101,73,204": null } },
      "the step at 101 72 204 has unloaded 1 above it"],
    [{ climbs: false },
      "I could not climb them from 101 71 206 to 101 74 202"]]) {
    const { seen } = await check(setup);
    assert.equal(seen.climbed.length, setup.extra ? 0 : 1);
    assert.deepEqual(seen.spots, [{ by: "Builder",
      label: "the tower stairs at 101 71 206", reason: result }]);
    assert.deepEqual([seen.work, seen.todo, seen.writes], [[], [], []]);
    assert.deepEqual(logged,
      [`tower: stairs at 101 71 206 fail the walk check: ${result}`]);
  }
  const { seen } = await check({ wide: true,
    extra: { "100,74,204": "stone" } });
  assert.deepEqual([seen.climbed, seen.spots.length], [[cells], 1]);
});

test("checkStairs - of two runs, one 33 blocks away is skipped and the "
  + "next, 32 away, is climbed", async () => {
  const { seen } = await check({ wide: true, at: [133, 71, 206] });
  assert.deepEqual(seen.climbed, [cells]);
});

test("checkStairs - both runs of a 2-wide flight are climbed", async () => {
  const { seen } = await check({ wide: true });
  assert.deepEqual([seen.climbed, seen.writes], [[cellsAt(100), cells], []]);
});

test("checkStairs - a run near the start is climbed after a climb that "
  + "ended far from it", async () => {
  const { seen } = await check({ wide: true, climbEnd: [300, 71, 206] });
  assert.deepEqual(seen.climbed, [cellsAt(100), cells]);
});

test("checkStairs - a run 33 blocks from the start is climbed when the "
  + "last climb ended beside it", async () => {
  const { seen } = await check({ wide: true, at: [68, 71, 206],
    climbEnd: [101, 71, 206] });
  assert.deepEqual(seen.climbed, [cellsAt(100), cells]);
});

test("checkStairs - a stop before or during a climb records nothing and "
  + "ends the check", async () => {
  for (const [setup, climbs] of [[{ stops: true }, 1], [{ stopped: true },
    0]]) {
    const { seen } = await check({ wide: true, ...setup });
    assert.equal(seen.climbed.length, climbs);
    assert.deepEqual([seen.work, seen.spots, seen.todo, seen.writes],
      [[], [], [], []]);
  }
});

test("climbFlight - a builder stopped before or on the way goes no "
  + "further", async () => {
  for (const cancel of [true, false]) {
    let walked = 0;
    const npc = { cancel, bot: { pathfinder: { goto: async () => {
      walked++;
      npc.cancel = true;
    } } } };
    assert.equal(await constructionMethods.climbFlight.call(npc, cells),
      false);
    assert.equal(walked, cancel ? 0 : 1);
  }
});

test("checkStairs - a flight climbing from ground outside the design is "
  + "checked", async () => {
  const { seen } = await check({ without: ["1,0,6"] });
  assert.deepEqual(seen.climbed, [cells]);
});

test("climbFlight - every other cell is a via point and the last is stood "
  + "on; a missed one stops the climb", async () => {
  const feet = ([x, y, z]) => [x, y + 1, z];
  for (const [path, reach, walked, climbed] of [[cells, 9, 3, true],
    [cells.slice(0, 4), 9, 3, true], [cells, 1, 2, false]]) {
    const via = [];
    let cleared = 0;
    const pathfinder = { setGoal: () => cleared++,
      goto: (goal) => (via.push([goal.constructor.name, goal.x, goal.y,
        goal.z]) <= reach ? Promise.resolve()
        : Promise.reject(new Error("noPath"))) };
    assert.equal(await constructionMethods.climbFlight.call(
      { bot: { pathfinder } }, path), climbed);
    const points = [path[0], path[2], path[path.length - 1]];
    assert.deepEqual(via, points.slice(0, walked).map((cell, i) =>
      [i === 2 ? "GoalBlock" : "GoalNear", ...feet(cell)]));
    assert.equal(cleared, climbed ? 0 : 1);
  }
});
