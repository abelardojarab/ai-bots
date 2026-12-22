const test = require("node:test");
const assert = require("node:assert/strict");
const { stationSpot, supplyStation, whyKept } = require("../lib/stations");

// a tiny world: stone floor at y 68 everywhere, air above, plus whatever `extra` says
function world(extra = {}) {
  const at = (x, y, z) => extra[`${x},${y},${z}`] ?? (y <= 68 ? "minecraft:stone" : "minecraft:air");
  const TAGS = { "#minecraft:air": /^minecraft:air$/, "#minecraft:doors": /_door$/, "#minecraft:beds": /_bed$/, "#minecraft:slabs": /_slab$/,
    "#minecraft:stairs": /_stairs$/, "#minecraft:wool_carpets": /_carpet$/, "#minecraft:leaves": /_leaves$/ };
  return async (what, x, y, z) => (TAGS[what] ? TAGS[what].test(at(x, y, z)) : at(x, y, z) === what);
}

test("the workstation goes near the bed, not beside it", async () => {
  const s = await stationSpot({ x: 0, y: 69, z: 0 }, world({ "0,69,0": "minecraft:red_bed" }));
  assert.ok(s && Math.max(Math.abs(s.x), Math.abs(s.z)) === 2, JSON.stringify(s));
});

test("never in or next to water, nor on a path", async () => {
  const extra = { "0,69,0": "minecraft:red_bed" };
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) if (Math.abs(x) + Math.abs(z) > 0 && Math.max(Math.abs(x), Math.abs(z)) <= 3) extra[`${x},68,${z}`] = "minecraft:water";
  extra["4,68,0"] = "minecraft:dirt_path";
  const s = await stationSpot({ x: 0, y: 69, z: 0 }, world(extra));
  assert.ok(s, "a dry spot exists at the edge");
  const wet = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([a, b, c]) => extra[`${s.x + a},${s.y + b},${s.z + c}`] === "minecraft:water");
  assert.ok(!wet, JSON.stringify(s));
  assert.notDeepEqual([s.x, s.z], [4, 0]);
});

test("no home, no workstation", async () => {
  assert.equal(await stationSpot(null, world()), null);
});

test("a station already at home is reused, not doubled", async () => {
  const { existingStation } = require("../lib/stations");
  const w = world({ "0,69,0": "minecraft:red_bed", "2,69,1": "minecraft:cartography_table" });
  const s = await existingStation({ x: 0, y: 69, z: 0 }, "minecraft:cartography_table", w);
  assert.deepEqual([s.x, s.y, s.z], [2, 69, 1]);
  assert.equal(await existingStation({ x: 0, y: 69, z: 0 }, "minecraft:loom", w), null);
});

test("a home gets its own station, else a stored one that goes back when it "
  + "can't be set down, else none", async () => {
  const bed = { x: 0, y: 69, z: 0 };
  const supply = async (extra, stored, fits = true) => {
    const calls = [];
    const { how, spot } = await supplyStation(bed, "minecraft:loom", {
      is: world({ "0,69,0": "minecraft:red_bed", ...extra }),
      withdraw: async (block) => { calls.push(block); return stored; },
      place: async ({ x, y, z }) => { calls.push([x, y, z]); return fits; },
      putBack: async (block) => calls.push(`${block} back`) });
    return { how, at: spot && [spot.x, spot.y, spot.z], calls };
  };
  assert.deepEqual(await supply({ "2,69,1": "minecraft:loom" }, 1),
    { how: "took", at: [2, 69, 1], calls: [] });
  assert.deepEqual(await supply({}, 1), { how: "placed", at: [-2, 69, 0],
    calls: ["minecraft:loom", [-2, 69, 0]] });
  assert.deepEqual(await supply({}, 1, false), { how: "not placed",
    at: undefined, calls: ["minecraft:loom", [-2, 69, 0],
      "minecraft:loom back"] });
  assert.deepEqual(await supply({}, 0), { how: "none stored", at: undefined,
    calls: ["minecraft:loom"] });
  const water = {};
  for (let x = -5; x <= 5; x++) {
    for (let z = -5; z <= 5; z++) water[`${x},68,${z}`] = "minecraft:water";
  }
  assert.deepEqual(await supply(water, 1),
    { how: "no spot", at: undefined, calls: [] });
});

// data is what the live server answers to "data get block"
test("only an empty, unclaimed station with nothing attached is spare", () => {
  const holds = (contents) => `1, 2, 3 has the following block data: {${
    contents}}`;
  const plain = "The target block is not a block entity";
  const air = Array(6).fill("air");
  const why = (changes) => whyKept({ name: "smoker", properties: {},
    data: holds("Items: []"), near: air, claimed: false, ...changes });
  const beside = (...near) => ({ near: [...near, ...air].slice(0, 6) });
  for (const spare of [{}, { name: "composter", properties: { level: 0 },
    data: plain }, { name: "cauldron", data: plain },
  { name: "lectern", properties: { has_book: false }, data: holds("z: 1") },
  beside("cave_air", "stone", "smoker")]) {
    assert.equal(why(spare), null, JSON.stringify(spare));
  }
  for (const [reason, ...cases] of [
    [/not a spare/, { name: "barrel" }, { name: "stone" }],
    [/in use/, { claimed: true }],
    [/could not be read/, { data: null }, { data: "" },
      { data: "That position is not loaded" }],
    [/contents/, { data: holds("Items: [{Slot: 0b}]") },
      { name: "lectern", properties: { has_book: true }, data: holds("z: 1") },
      { name: "lectern", properties: { has_book: false },
        data: holds('Book: {id: "minecraft:written_book"}') },
      { name: "composter", properties: { level: 3 }, data: plain },
      { name: "lava_cauldron", data: plain }],
    [/not loaded/, beside("air", "air", null)],
    [/machine/, beside("air", "hopper")],
    [/attached/, beside("lantern"), beside("air", "oak_hanging_sign"),
      beside("air", "soul_lantern"), beside("air", "bell"),
      ...["oak_wall_sign", "stone_button", "lever", "ladder",
        "tripwire_hook", "bell", "vine"]
        .map((side) => beside("air", "stone", side))]]) {
    for (const each of cases) {
      assert.match(why(each) ?? "spare", reason, JSON.stringify(each));
    }
  }
});
