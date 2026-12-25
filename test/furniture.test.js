// The furniture in the NPCs' houses: getting it, and working with it.
const test = require("node:test"), assert = require("node:assert/strict");
const sent = [];
let answer = "Changed the block";
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none, writeJSON() {},
  sleep: async () => {},
  rcon: async (command) => { sent.push(command); return answer; } } };
const { TownContext, setGlobalContext } = require("../lib/context");
const { methods, EXTRA } = require("../lib/npc");
const { materialsFor } = require("../lib/crafting");
const WORKSHOP = { furnace: [90, 1, 0], crafting_table: [9, 1, 0],
  smithing_table: [95, 1, 0] };

// Returns an NPC in a room of 9 by 9 blocks with blocks in it, the stock of
// the storehouse, its home and what it recorded. On all four sides a wide
// doorway leads to a room that is not its own.
function dweller(stock = {}, blocks = {}, home = {}) {
  const work = [];
  const house = { x: 0, z: 0, inside: { x: 4, y: 1, z: 4 }, ...home };
  sent.length = 0;
  answer = "Changed the block";
  setGlobalContext(new TownContext({ state: { houses: { Glimmer: house },
    claims: [{ x1: 50, x2: 58, z1: 50, z2: 58 },
      { site: { x: 0, z: 50 }, x1: 0, x2: 8, z1: 50, z2: 58 },
      { site: { x: 50, z: 0 }, x1: 50, x2: 58, z1: 0, z2: 8 },
      { site: { x: 0, z: 0 }, x1: 0, x2: 8, z1: 0, z2: 8 }] },
    saveState() {}, behaviors: { workshop: WORKSHOP },
    team: { addWork: ({ label }) => work.push(label) },
    inventory: { refresh: async () => {}, count: (id) => stock[id] ?? 0,
      withdraw: async (id, count) => {
        const taken = Math.min(count, stock[id] ?? 0);
        if (taken) stock[id] -= taken;
        return { taken };
      },
      deposit: async (id, count) => {
        stock[id] = (stock[id] ?? 0) + count;
        return count;
      } } }));
  const doorway = (at) => at >= 3 && at <= 5;
  const line = (at, along) => at === -8 || at === 16
    || ((at === 0 || at === 8) && !doorway(along));
  const wall = (x, z) => line(x, z) || line(z, x);
  const npc = { ...methods, name: "Glimmer", walkRoute: async () => {},
    workAt: async () => {}, bot: { entity: { position: { x: 4, z: 4 } } },
    blockName: (x, y, z) => blocks[`${x},${y},${z}`]
      ?? (y <= 0 || y >= 5 || wall(x, z) ? "stone" : "air") };
  return { npc, house, stock, work };
}

test("a piece from the storehouse goes to a wall of the own house",
  async () => {
    const { npc, house, stock, work } = dweller({ barrel: 2 });
    assert.equal(await npc.furnish("barrel"),
      "put a barrel in my house, for keeping food");
    const [x, y, z] = house.furniture.barrel;
    assert.deepEqual(sent,
      [`setblock ${x} ${y} ${z} minecraft:barrel keep`]);
    assert.ok(y === 1 && [x, z].every((at) => at > 0 && at < 8)
      && [x, z].some((at) => at === 1 || at === 7));
    assert.equal(stock.barrel, 1);
    assert.equal(work.length, 1);
  });

for (const [side, isOpen] of Object.entries({
  west: (x, z) => x < 0 || (z === 4 && x < 8),
  east: (x, z) => x > 8 || (z === 4 && x > 0),
  north: (x, z) => z < 0 || (x === 4 && z < 8),
  south: (x, z) => z > 8 || (x === 4 && z > 0) })) {
  test(`a full house gets nothing, though there is room to the ${side}`,
    async () => {
      const { npc, stock } = dweller({ barrel: 1 });
      const { blockName } = npc;
      npc.blockName = (x, y, z) => (y === 1 && !isOpen(x, z)
        ? "barrel" : blockName(x, y, z));
      assert.equal(await npc.furnish("barrel"),
        "no room for a barrel in my house");
      assert.deepEqual([stock.barrel, sent], [1, []]);
    });
}

test("a new piece never goes where a carpet is",
  async () => {
    const { npc, house } = dweller({ barrel: 2 });
    await npc.furnish("barrel");
    const spot = house.furniture.barrel;
    house.furniture = { white_carpet: spot };
    npc.ownFurniture = () => house.furniture;
    assert.notDeepEqual(Object.values(npc.furnitureSpot().head), spot);
    house.furniture = {};
    assert.deepEqual(Object.values(npc.furnitureSpot().head), spot);
  });

test("decorations are made from wool, and stand in the house too",
  async () => {
    assert.deepEqual(["white_carpet", "white_banner"].map((id) =>
      materialsFor(id, () => 64)?.take),
    [{ white_wool: 2 }, { white_wool: 6, stick: 1 }]);
    for (const id of ["lectern", "lantern", "white_carpet", "white_banner"]) {
      const { npc, house } = dweller({ [id]: 1 });
      assert.match(await npc.furnish(id), /^put a /);
      assert.ok(house.furniture[id], id);
    }
  });

test("without a house of its own there is no spot for furniture", () => {
  const { npc, house } = dweller();
  house.z = 7;
  assert.equal(npc.furnitureSpot(), null, "no claim");
  npc.name = "Nobody";
  assert.equal(npc.furnitureSpot(), null, "no house");
});

test("without a free wall there is no spot for furniture", () => {
  const { npc } = dweller();
  npc.blockName = () => "stone";
  assert.equal(npc.furnitureSpot(), null);
});

test("a piece the storehouse lacks is made from its materials", async () => {
  const { npc, house, stock } = dweller({ cobblestone: 9 });
  npc.makeStation = async (id) => {
    if (stock.cobblestone < 8) return "no materials";
    stock.cobblestone -= 8;
    stock[id] = 1;
    return null;
  };
  await npc.furnish("furnace");
  assert.ok(house.furniture.furnace);
  assert.deepEqual(stock, { cobblestone: 1, furnace: 0 });
  delete house.furniture;
  assert.equal(await npc.furnish("furnace"), "no furnace: no materials");
});

test("a piece that finds no room goes back into the storehouse", async () => {
  const { npc, house, stock } = dweller({ loom: 1 });
  answer = "Could not set the block";
  assert.equal(await npc.furnish("loom"), "no room for a loom in my house");
  assert.deepEqual([stock.loom, house.furniture], [1, undefined]);
});

test("an interrupted NPC puts the piece back and may try again that day",
  async () => {
    const { npc, house, stock } = dweller({ crafting_table: 1 });
    npc.cancel = true;
    assert.match(await npc.furnishHome(), /^interrupted/);
    assert.deepEqual([stock.crafting_table, house.furnishedAt, sent],
      [1, undefined, []]);
    npc.cancel = false;
    assert.match(await npc.furnishHome(), /^put a crafting table/);
  });

test("a piece someone else took first is not placed", async () => {
  const { npc, house } = dweller();
  npc.makeStation = async () => null;
  assert.equal(await npc.furnish("loom"), "someone took it");
  assert.deepEqual([house.furniture, sent], [undefined, []]);
});

test("a piece in a chunk that is not loaded counts as standing", () => {
  const { npc } = dweller({}, {}, { furniture: { loom: [1, 1, 1] } });
  npc.blockName = () => null;
  assert.deepEqual(npc.ownFurniture(), { loom: [1, 1, 1] });
});

test("only known furniture, once, and only in an own house", async () => {
  const { npc, house } = dweller({ tnt: 1, chest: 1 },
    { "1,1,1": "chest[facing=north]" }, { workshop: { chest: [1, 1, 1] } });
  assert.match(await npc.furnish("tnt"), /^furniture is one of: crafting/);
  assert.equal(await npc.furnish("chest"), "my house has a chest");
  house.z = 7;
  assert.match(await npc.furnish("loom"), /^no house/, "no claim");
  house.z = 0;
  delete house.inside;
  assert.match(await npc.furnish("loom"), /^no house/);
  assert.deepEqual(sent, []);
});

test("a house gets the first piece it lacks, one a day", async () => {
  const day = 24 * 3600000;
  const { npc, house } = dweller({ furnace: 1, smoker: 1 },
    { "1,1,1": "crafting_table", "2,1,1": "air" },
    { workshop: { table: [1, 1, 1], furnace: [2, 1, 1] } });
  assert.match(await npc.furnishHome(day), /^put a furnace/);
  assert.equal(await npc.furnishHome(2 * day - 1), null);
  npc.ownFurniture = () => Object.fromEntries(
    Object.keys(require("../lib/npc/furniture").FURNITURE)
      .map((id) => [id, [0, 0, 0]]));
  assert.equal(await npc.furnishHome(2 * day), null);
  assert.equal(house.furnishedAt, day);
  delete house.inside;
  assert.equal(await npc.furnishHome(9 * day), null);
});

test("it works at its own furniture and tells of it while it stands", () => {
  const blocks = { "1,1,1": "crafting_table", "2,1,1": "furnace",
    "3,1,1": "smoker", "4,1,1": "smithing_table" };
  const { npc, house } = dweller({}, blocks, {
    workshop: { table: [1, 1, 1], furnace: [2, 1, 1] },
    furniture: { smoker: [3, 1, 1], smithing_table: [4, 1, 1] } });
  const place = (id) => npc.workshopFor(id, false).pos;
  assert.deepEqual(["cooked_cod", "torch", "netherite_axe"].map(place),
    [[3, 1, 1], [1, 1, 1], [4, 1, 1]]);
  assert.match(npc.furnitureText(), /smoker at 3 1 1 \(cooking faster\)/);
  blocks["3,1,1"] = "air";
  assert.deepEqual(place("bread"), [2, 1, 1]);
  blocks["4,1,1"] = "air";
  delete house.workshop;
  assert.deepEqual(["bread", "torch", "netherite_axe"].map(place),
    [WORKSHOP.furnace, WORKSHOP.crafting_table, WORKSHOP.smithing_table]);
  assert.equal(npc.furnitureText(), "");
});

test("an NPC works on a free side, else in front of a piece", async () => {
  const stone = Object.fromEntries(["2,2,5", "2,1,3", "3,1,4", "6,1,3",
    "6,2,5", "5,2,4"].map((at) => [at, "stone"]));
  const { npc } = dweller({}, { ...stone, "4,1,2": "red_carpet",
    "4,2,2": "light", "2,1,4": "loom", "6,1,4": "loom" });
  const stood = [], { blockName } = npc;
  Object.assign(npc, { workAt: methods.workAt, cancel: true });
  npc.bot.lookAt = async () => {};
  npc.walkRoute = async ({ x, z }) => {
    stood.push([x, z]);
    npc.blockName = blockName;
  };
  for (const pos of [[4, 1, 1], [6, 1, 7], [6, 1, 4], [2, 1, 4], [0, 1, 0]]) {
    await npc.workAt({ pos }, 0);
  }
  assert.deepEqual(stood.splice(0), [[4.5, 2.5], [6.5, 6.5], [7.5, 4.5],
    [1.5, 4.5], [0.5, 1.5]]);
  // in its house, which loads only when it is there
  for (const pos of [[6, 1, 7], [16, 1, 4]]) {
    npc.blockName = () => null;
    await npc.workAt({ pos }, 0);
  }
  assert.deepEqual(stood, [[4.5, 4.5], [6.5, 6.5], [16.5, 5.5]]);
});

test("the furnish job takes the name as a player says it", async () => {
  const npc = { furnish: async (id) => id };
  assert.equal(await EXTRA.furnish.call(npc, { text: " a Crafting Table " }),
    "crafting_table");
  assert.equal(await EXTRA.furnish.call(npc, {}), "");
});
