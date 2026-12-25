// Holiday decorations in a stub world: grass at y 68, lamp posts at
// POSTS, air else. The stub takes lib/core.js's place (it needs the live
// secrets); air and blocks are the replies of the live server.
const test = require("node:test");
const assert = require("node:assert/strict");

const world = new Map();
let loaded = true;
const POSTS = [[10, 0], [-20, 6]];
const key = (x, y, z) => `${x} ${y} ${z}`;
const at = (x, y, z) => world.get(key(x, y, z))
  ?? (y < 69 ? "grass_block" : "air");
require.cache[require.resolve("../lib/core")] = { exports: { log() {},
  rcon: async (command) => {
    if (!loaded) return "That position is not loaded";
    const [, place, block] = command
      .match(/^setblock (\S+ \S+ \S+) minecraft:([^\s[]+)\S* keep$/) ?? [];
    if (place) {
      if (world.has(place)) return "Could not set the block";
      world.set(place, block);
      return "Changed the block at 1, 2, 3";
    }
    const [, how, spot, name, run] = command
      .match(new RegExp("^execute (if|unless) block (\\S+ \\S+ \\S+) "
        + "minecraft:(\\S+)( run.*)?$"));
    const same = world.get(spot) === name;
    if (run && same) world.delete(spot);
    return same === (how === "if") ? "Test passed" : "Test failed";
  } } };
const { Holidays, monthDay, centrepiece, THEMES } =
  require("../lib/holidays");
const list = require("../config/behaviors.json").holidays.list;

const CHRISTMAS = new Date("2026-12-24T20:00:00Z");
const AFTER = new Date("2027-01-20T20:00:00Z");

function town() {
  world.clear();
  loaded = true;
  for (const [x, z] of POSTS) {
    ["dark_oak_fence", "dark_oak_fence", "redstone_lamp",
      "daylight_detector"].forEach((block, up) =>
      world.set(key(x, 69 + up, z), block));
  }
  // the town's older posts, and a light on a railing
  ["oak_fence", "oak_fence", "oak_fence", "lantern"].forEach((block, up) =>
    world.set(key(30, 69 + up, 0), block));
  world.set(key(25, 69, 9), "oak_fence");
  world.set(key(25, 70, 9), "lantern");
  const state = {};
  const holidays = new Holidays({ state, saveState() {},
    behaviors: { holidays: { timeZone: "UTC", stops: ["plaza", "farm"],
      list } },
    places: { all: () => ({ plaza: { x: 0, y: 69, z: 0 },
      farm: { x: 5, y: 69, z: 5 } }) },
    team: { blockAt: (...cell) => ({ name: at(...cell) }) },
    works: { pathSet: () => new Map([["11,0", 69], ["0,0", 69]]) },
    blocksDoorway: (x, y, z) => x === 9 && z === 0 });
  // and one with a soul lantern
  ["spruce_fence", "spruce_fence", "soul_lantern"].forEach((block, up) =>
    world.set(key(-12, 69 + up, -9), block));
  const blocksByName = { redstone_lamp: { id: 1 }, lantern: { id: 2 },
    soul_lantern: { id: 3 } };
  const said = [], walks = [];
  const npc = { name: "Gemini", cancel: false,
    async say(text) { said.push(text); },
    async goTo(...where) { walks.push(where.slice(0, 3)); },
    async settle() {},
    bot: { swingArm() {}, entity: { position: { x: 0, z: 0 } },
      registry: { blocksByName },
      findBlocks: ({ matching }) => [...world].filter(([, block]) =>
        matching.includes(blocksByName[block]?.id))
        .map(([cell]) => cell.split(" ").map(Number))
        .map(([x, y, z]) => ({ x, y, z })) } };
  return { holidays, state, npc, said, walks, before: new Map(world) };
}

test("dates: easter moves, and a holiday may go past New Year", () => {
  assert.deepEqual([2024, 2025, 2026, 2038].map((year) =>
    monthDay("easter", year)), ["03-31", "04-20", "04-05", "04-25"]);
  assert.equal(monthDay("easter-7", 2026), "03-29");
  assert.deepEqual(["easter + 1", "april-5", "13-01", "04-32", "01-00",
    undefined].map((when) => monthDay(when, 2026)), Array(6).fill(null));
  const { holidays } = town();
  const on = (day) => holidays.today(new Date(`${day}T12:00:00Z`))?.name;
  assert.deepEqual(["2026-11-30", "2026-12-01", "2027-01-06", "2027-01-07",
    "2026-04-06", "2026-10-31"].map(on), [undefined, "Christmas",
    "Christmas", undefined, "Easter", "Halloween"]);
});

test("no holiday without a list, or with a wrong date or theme", () => {
  const today = (list) => new Holidays({ behaviors: { holidays: list
    && { timeZone: "UTC", list } } }).today(CHRISTMAS);
  const right = { theme: "christmas", from: "12-01", to: "01-06" };
  assert.equal(today([right]), right);
  assert.equal(today(undefined), null);
  for (const wrong of [{ theme: "party" }, { from: "easter + 1" },
    { to: undefined }]) assert.equal(today([{ ...right, ...wrong }]), null);
});

test("a picture stands upright, and the tree has a trunk and baubles", () => {
  const flag = centrepiece(THEMES.independence);
  assert.equal(flag.length, 25);
  assert.deepEqual([flag[0], flag.at(-1)],
    [[-2, 0, 0, "red_wool"], [2, 4, 0, "red_wool"]]);
  assert.deepEqual(flag.filter(([, , , block]) => block === "blue_wool")
    .map(([dx, dy]) => [dx, dy]), [[-2, 3], [-1, 3], [-2, 4], [-1, 4]]);
  const tree = centrepiece(THEMES.christmas);
  const cells = new Map(tree.map(([dx, dy, dz, block]) =>
    [key(dx, dy, dz), block]));
  assert.equal(cells.size, tree.length, "no cell twice");
  assert.equal(cells.get("0 1 0"), "spruce_log");
  assert.ok(cells.has("2 1 2") && !cells.has("2 2 2"));
  assert.equal(cells.get("0 1 -1"), "spruce_leaves[persistent=true]");
  assert.ok(tree.filter(([, , , block]) => /wool/.test(block)).length > 5);
});

test("each holiday's theme has a centrepiece of real blocks", () => {
  for (const { theme } of list) {
    const blocks = centrepiece(THEMES[theme]);
    assert.ok(blocks.length > 15, theme);
    assert.ok(blocks.every(([dx, dy, dz, block]) => block
      && Math.abs(dx) < 3 && Math.abs(dz) < 3 && dy >= 0 && dy < 9), theme);
  }
});

test("the town is decorated once, off paths and doorways, and is as before "
  + "when the holiday is over", async () => {
  const { holidays, state, npc, before } = town();
  assert.equal(holidays.due(CHRISTMAS), true);
  await holidays.round(npc, CHRISTMAS);
  assert.equal(holidays.due(CHRISTMAS), false);
  // the first post: not on the path east or in the doorway west of it
  assert.ok(world.has(key(10, 69, 1)));
  assert.ok(!world.has(key(11, 69, 0)) && !world.has(key(9, 69, 0)));
  // the second post, once although both stops see it
  assert.equal(state.holiday.placed.filter(([x]) => x < -18).length, 1);
  const { middle } = state.holiday;
  assert.ok(Math.max(Math.abs(middle.x), Math.abs(middle.z)) > 3);
  assert.equal(world.get(key(middle.x, 69, middle.z)), "spruce_log");
  assert.equal(world.size - before.size, state.holiday.placed.length);
  assert.equal(holidays.due(AFTER), true);
  assert.equal(await holidays.round(npc, AFTER), "took down Christmas");
  assert.equal(await holidays.round(npc, AFTER), "no holiday now");
  assert.deepEqual(world, before);
  assert.equal(state.holiday, undefined);
  assert.equal(holidays.due(AFTER), false);
});

test("what a player changed stays, and blocks out of reach wait",
  async () => {
    const { holidays, state, npc } = town();
    await holidays.round(npc, CHRISTMAS);
    const { placed } = state.holiday, count = placed.length;
    assert.ok(count > 0);
    const theirs = key(...placed[0]);
    world.set(theirs, "gold_block");
    loaded = false;
    await holidays.round(npc, AFTER);
    assert.equal(state.holiday.placed.length, count);
    loaded = true;
    await holidays.round(npc, AFTER);
    assert.equal(world.get(theirs), "gold_block");
    assert.equal(state.holiday, undefined);
  });

test("a round stopped halfway up the tree goes on there", async () => {
  const { holidays, state, npc, walks } = town();
  const swing = () => { npc.cancel = state.holiday.placed.length > 5; };
  npc.bot.swingArm = swing;
  await holidays.round(npc, CHRISTMAS);
  assert.equal(state.holiday.placed.length, 6);
  assert.deepEqual(walks, [[0, 69, 0]]);
  assert.equal(holidays.due(CHRISTMAS), true);
  const { middle } = state.holiday;
  npc.cancel = false;
  // a player is faster at one cell: theirs is not noted
  let theirs;
  npc.bot.swingArm = () => {
    if (theirs) return;
    theirs = key(...state.holiday.placed.at(-1));
    world.set(theirs, "stone");
  };
  await holidays.round(npc, CHRISTMAS);
  assert.equal(holidays.due(CHRISTMAS), false);
  assert.deepEqual(state.holiday.middle, middle);
  assert.equal(world.get(theirs), "stone");
  const cells = state.holiday.placed.map((each) => key(...each));
  assert.ok(!cells.includes(theirs));
  assert.equal(new Set(cells).size, cells.length);
  assert.equal(cells.length,
    centrepiece(THEMES.christmas).length - 1 + POSTS.length + 2);
  // stopped while taking down
  npc.bot.entity.position.x = 1000;
  npc.goTo = async () => { npc.cancel = state.holiday.placed.length < 9; };
  await holidays.round(npc, AFTER);
  assert.equal(state.holiday.placed.length, 7);
});

test("called away on the way there, the mayor starts nothing", async () => {
  const { holidays, state, npc } = town();
  npc.goTo = async () => { npc.cancel = true; };
  await holidays.round(npc, CHRISTMAS);
  assert.equal(state.holiday.middle, undefined);
  assert.equal(state.holiday.done, false);
});

test("what the server did not get to is tried again", async () => {
  // the tree alone, and then the lamp posts alone
  const bare = town();
  bare.npc.bot.findBlocks = () => [];
  const { holidays, state, npc } = town();
  const { openSpot } = holidays;
  holidays.openSpot = () => null;
  loaded = false;
  for (const each of [bare, { holidays, state, npc }]) {
    await each.holidays.round(each.npc, CHRISTMAS);
    assert.deepEqual([each.state.holiday.placed.length,
      each.state.holiday.done], [0, false]);
  }
  holidays.openSpot = openSpot;
  loaded = true;
  await holidays.round(npc, CHRISTMAS);
  assert.equal(state.holiday.done, true);
  assert.equal(world.get(key(state.holiday.middle.x, 69,
    state.holiday.middle.z)), "spruce_log");
});

test("the next holiday waits until the last one is down", async () => {
  const { holidays, state, npc, said } = town();
  await holidays.round(npc, CHRISTMAS);
  loaded = false;
  const valentine = new Date("2027-02-10T20:00:00Z");
  assert.match(await holidays.round(npc, valentine), /still up/);
  assert.equal(state.holiday.name, "Christmas");
  loaded = true;
  // called away at the last block: the new one waits for the next round
  const { size } = world;
  npc.bot.entity.position.x = 1000;
  npc.goTo = async () => { npc.cancel = state.holiday.placed.length === 1; };
  await holidays.round(npc, valentine);
  assert.ok(world.size < size);
  assert.equal(state.holiday, undefined);
  npc.cancel = false;
  npc.goTo = async () => {};
  delete holidays.context.behaviors.holidays.stops;
  await holidays.round(npc, valentine);
  assert.equal(state.holiday.name, "Valentine's Day");
  assert.ok(![...world.values()].includes("spruce_log"));
  assert.deepEqual(said.map((text) => /over/.test(text)),
    [false, true, true, false]);
});

test("the centrepiece stands on the nearest open, solid ground", () => {
  const { holidays } = town();
  const spot = (blocked) => {
    world.clear();
    for (const [cell, block] of blocked) world.set(key(...cell), block);
    return holidays.openSpot({ x: 0, y: 69, z: 0 }, at, (x, y, z) =>
      at(x, y, z) === "air");
  };
  assert.deepEqual(spot([]), { x: 0, y: 69, z: 0 });
  for (const [cell, block] of [[[0, 68, 0], "water"], [[3, 69, 3], "chest"],
    [[-3, 77, 0], "oak_leaves"]]) {
    const { x, z } = spot([[cell, block]]);
    const away = Math.max(Math.abs(x - cell[0]), Math.abs(z - cell[2]));
    assert.equal(away, 4, block);
    assert.ok(Math.hypot(x, z) <= 4, block);
  }
  const lake = [];
  for (let x = -43; x <= 43; x++) {
    for (let z = -43; z <= 43; z += 7) lake.push([[x, 68, z], "water"]);
  }
  assert.equal(spot(lake), null);
});

test("lamp posts get something on soft ground with air above, also when "
  + "there is no room for a tree or a stop is unknown", async () => {
  const { holidays, state, npc, walks } = town();
  let searches = 0;
  holidays.openSpot = () => { searches++; return null; };
  holidays.context.behaviors.holidays.stops = ["farm", "nowhere", "plaza"];
  // the first post: stone south of it, leaves over the north side
  world.set(key(10, 68, 1), "stone");
  world.set(key(10, 70, -1), "oak_leaves");
  // the second: a chest on the east side
  world.set(key(-19, 69, 6), "chest");
  await holidays.round(npc, CHRISTMAS);
  assert.deepEqual(state.holiday.placed.map(([x]) => x)
    .sort((one, other) => one - other), [-21, -11, 31]);
  assert.equal(searches, 1);
  assert.equal(state.holiday.done, true);
  assert.deepEqual(walks, [[5, 69, 5], [31, 69, 0], [0, 69, 0]]);
  npc.bot.entity.position.x = 5;
  await holidays.near(npc, -19, 69, 0);
  assert.equal(walks.length, 3);
  await holidays.near(npc, -20, 69, 0);
  assert.deepEqual(walks.at(-1), [-20, 69, 0]);
});
