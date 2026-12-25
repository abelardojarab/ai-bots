// The NPCs' wardrobes: armor stand, sword, tools, and changing clothes.
const test = require("node:test"), assert = require("node:assert/strict");
let world;
const AIR = "minecraft:air";
// Answers the commands of the wardrobe as the server does: world.npc and
// world.stand hold what those have on, world.chest the slots of the chest.
// Item commands that world.refuse matches fail, and with it any summoning.
async function rcon(command) {
  const who = (name) => (name.startsWith("@e") ? world.stand : world.npc);
  let match;
  if (/^summon/.test(command)) {
    if (world.refuse) return "Unable to summon entity";
    world.summoned.push(command);
    world.stand = {};
    return "Summoned new Armor Stand";
  }
  if (/^execute if entity/.test(command)) {
    return world.stand ? "Test passed" : "Test failed";
  }
  if (/^data get block/.test(command)) {
    if (world.unloaded) return "That position is not loaded";
    return `1, 1, 1 has the following block data: [${
      Object.entries(world.chest).map(([slot, id]) =>
      `{Slot: ${slot}b, id: "${id}", count: 1}`).join(", ")}]`;
  }
  if ((match = command.match(
    /^item replace block 1 1 1 container\.(\d+) with (.+)$/))) {
    world.chest[match[1]] = match[2];
    return "Replaced a slot";
  }
  match = command.match(
    /^item replace entity (\S+) (\S+) (?:with (\S+)|from entity (\S+) \S+)$/);
  assert.ok(match, command);
  const [, to, slot, item, from] = match;
  if (world.refuse?.test(command) || !who(to)) return "No entity was found";
  who(to)[slot] = item ?? who(from)[slot] ?? AIR;
  return "Replaced a slot";
}
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none, writeJSON() {},
  sleep: async () => {}, rcon } };
const { TownContext, setGlobalContext } = require("../lib/context");
const { methods, EXTRA } = require("../lib/npc");
const { materialsFor } = require("../lib/crafting");
const DAY = 24 * 3600000;
const GOLD = { armor_stand: 1, golden_chestplate: 1, golden_leggings: 1,
  golden_boots: 1, golden_sword: 1, iron_pickaxe: 1, stone_axe: 1,
  stone_shovel: 1, stone_hoe: 1 };

// Returns an NPC in a room of 9 by 9 blocks, its home and the storehouse's
// stock.
function dweller(stock = { ...GOLD }, armor = "golden") {
  world = { npc: {}, stand: null, chest: { 0: "minecraft:stick" },
    summoned: [] };
  const home = { x: 0, z: 0, inside: { x: 4, y: 1, z: 4 },
    workshop: { chest: [1, 1, 1] } };
  setGlobalContext(new TownContext({ state: { houses: { Qwen: home },
    claims: [{ site: { x: 0, z: 0 }, x1: 0, x2: 8, z1: 0, z2: 8 }] },
    saveState() {}, team: { addWork() {} },
    inventory: { refresh: async () => {}, count: (id) => stock[id] ?? 0,
      withdraw: async (id) => {
        if (!stock[id]) return { taken: 0, stacks: [] };
        stock[id]--;
        return { taken: 1, stacks: [{ components: null, count: 1 }] };
      },
      deposit: async (id) => { stock[id] = (stock[id] ?? 0) + 1; },
      depositSpec: async (spec) => {
        const id = spec.replace("minecraft:", "");
        stock[id] = (stock[id] ?? 0) + 1;
      } } }));
  const wall = (at) => at <= 0 || at >= 8;
  const npc = { ...methods, name: "Qwen", cfg: { armor },
    walkRoute: async () => {}, makeStation: async () => "no materials",
    blockName: (x, y, z) => (y <= 0 || y >= 5 || wall(x) || wall(z)
      ? "stone" : String([x, y, z]) === "1,1,1" ? "chest" : "air") };
  return { npc, home, stock };
}
const armorOf = (who) => ["chest", "legs", "feet"]
  .map((slot) => who[`armor.${slot}`]);
const SUIT = ["chestplate", "leggings", "boots"]
  .map((shape) => `minecraft:golden_${shape}`);

test("the wardrobe gets armor and a sword on the stand, tools in the chest",
  async () => {
    const { npc, home, stock } = dweller();
    assert.match(await npc.wardrobe(), /^put my chestplate, .*hoe away/);
    assert.deepEqual(armorOf(world.stand), SUIT);
    assert.equal(world.stand["weapon.mainhand"], "minecraft:golden_sword");
    assert.deepEqual(world.chest, { 0: "minecraft:stick",
      1: "minecraft:iron_pickaxe", 2: "minecraft:stone_axe",
      3: "minecraft:stone_shovel", 4: "minecraft:stone_hoe" });
    assert.ok(Object.values(stock).every((count) => count === 0));
    const [x, y, z] = home.wardrobe.at;
    assert.ok(y === 1 && [x, z].some((at) => at === 1 || at === 7));
    assert.equal(world.summoned.length, 1);
    assert.match(world.summoned[0], /wardrobe_qwen/);
    assert.equal(await npc.wardrobe(), null);
    assert.equal(world.summoned.length, 1);
  });

test("changing moves the armor, and never doubles or loses it", async () => {
  const { npc } = dweller();
  assert.match(await npc.outfit(true), /^no armor stand/);
  await npc.wardrobe();
  assert.equal(await npc.outfit(), "changed into my armor");
  assert.deepEqual([armorOf(world.npc), armorOf(world.stand)],
    [SUIT, [AIR, AIR, AIR]]);
  assert.match(await npc.outfit(true), /^I already wear my armor/);
  assert.match(npc.wardrobeText(), /golden boots.*You wear your armor/);
  assert.equal(await npc.outfit(false), "changed into my everyday clothes");
  assert.deepEqual([armorOf(world.npc), armorOf(world.stand)],
    [[AIR, AIR, AIR], SUIT]);
});

test("a refused or interrupted change leaves the armor on the stand",
  async () => {
    const { npc, home } = dweller();
    await npc.wardrobe();
    world.refuse = /armor.legs/;
    assert.match(await npc.outfit(true), /^could not change/);
    assert.deepEqual([armorOf(world.stand), armorOf(world.npc)],
      [SUIT, [AIR, undefined, undefined]]);
    world.refuse = null;
    npc.cancel = true;
    assert.match(await npc.outfit(true), /^interrupted/);
    assert.deepEqual([armorOf(world.stand), home.wardrobe.armored],
      [SUIT, false]);
  });

test("a lost stand is replaced, and armor that is worn goes onto it",
  async () => {
    const { npc, home, stock } = dweller();
    await npc.wardrobe();
    await npc.outfit(true);
    world.stand = null;
    assert.equal(await npc.outfit(false), "my armor stand is gone");
    Object.assign(stock, { armor_stand: 1, golden_boots: 1 });
    await npc.wardrobe();
    assert.deepEqual([stock.golden_boots, home.wardrobe.gear.sword,
      home.wardrobe.gear.hoe], [1, undefined, "minecraft:stone_hoe"]);
    assert.equal(await npc.outfit(false), "changed into my everyday clothes");
    assert.deepEqual(armorOf(world.stand), SUIT);
  });

test("a stand that finds no room goes back into the storehouse", async () => {
  const { npc, home, stock } = dweller();
  world.refuse = /./;
  assert.equal(await npc.wardrobe(), "no room for an armor stand");
  world.refuse = null;
  npc.walkRoute = async () => { npc.cancel = true; };
  assert.match(await npc.wardrobe(), /^interrupted/);
  assert.deepEqual([stock.armor_stand, home.wardrobe], [1, undefined]);
  npc.cancel = false;
  npc.walkRoute = async () => {};
  npc.blockName = () => "stone";
  assert.equal(await npc.wardrobe(), "no room for an armor stand");
  assert.equal(stock.armor_stand, 1);
  const bare = dweller({});
  assert.equal(await bare.npc.wardrobe(), "no armor stand");
  delete bare.home.inside;
  assert.match(await bare.npc.wardrobe(), /^no house/);
});

test("gear the stand refuses goes back into the storehouse", async () => {
  const { npc, home, stock } = dweller({ armor_stand: 1 });
  await npc.wardrobe();
  stock.golden_boots = 1;
  world.refuse = /./;
  assert.equal(await npc.wardrobe(), null);
  assert.deepEqual([stock.golden_boots, home.wardrobe.gear], [1, {}]);
});

test("missing gear is made, but never from the guard's iron", async () => {
  const { npc, stock } = dweller({ armor_stand: 1 }, "iron");
  const made = [];
  npc.makeStation = async (id) => { made.push(id); stock[id] = 1; };
  await npc.wardrobe();
  assert.deepEqual(made,
    ["stone_pickaxe", "stone_axe", "stone_shovel", "stone_hoe"]);
});

test("a full chest gets no tools, and leather comes with a stone sword",
  async () => {
    const { npc, stock } = dweller({ armor_stand: 1, stone_sword: 1,
      stone_hoe: 1 }, "leather");
    for (let slot = 0; slot < 27; slot++) world.chest[slot] = "minecraft:egg";
    assert.equal(await npc.wardrobe(), "put my sword away at home");
    assert.equal(stock.stone_hoe, 1);
  });

test("once a day the wardrobe is completed, or else the outfit changes",
  async () => {
    const { npc, home } = dweller();
    assert.match(await npc.wardrobeHome(DAY), /^put my/);
    assert.equal(await npc.wardrobeHome(2 * DAY - 1), null);
    npc.cancel = true;
    assert.match(await npc.wardrobeHome(2 * DAY), /^interrupted/);
    npc.cancel = false;
    assert.equal(await npc.wardrobeHome(2 * DAY), "changed into my armor");
    assert.equal(await npc.wardrobeHome(3 * DAY),
      "changed into my everyday clothes");
    delete home.inside;
    assert.equal(await npc.wardrobeHome(9 * DAY), null);
  });

test("a piece that comes later joins the armor that is worn", async () => {
  const { npc, home, stock } = dweller({ ...GOLD, golden_boots: 0 });
  await npc.wardrobe();
  assert.equal(await npc.outfit(true), "changed into my armor");
  assert.equal(world.npc["armor.feet"], undefined, "no boots yet");
  stock.golden_boots = 1;
  world.refuse = /armor.legs/;
  assert.match(await npc.wardrobe(), /^could not change/);
  assert.equal(stock.golden_boots, 1);
  world.refuse = null;
  world.stand = null;
  stock.armor_stand = 1;
  assert.equal(await npc.wardrobe(), "put my boots away at home");
  assert.deepEqual([armorOf(world.stand), home.wardrobe.armored],
    [SUIT, false]);
  await npc.outfit(true);
  await npc.outfit(false);
  assert.deepEqual(armorOf(world.stand), SUIT);
});

test("looking for a missing piece counts as the day's change", async () => {
  const { npc, home } = dweller({ ...GOLD, golden_boots: 0 });
  await npc.wardrobe();
  await npc.outfit(true);
  assert.equal(await npc.wardrobeHome(DAY),
    "changed into my everyday clothes");
  assert.equal(home.wardrobe.armored, false);
});

test("armor on a stand that is lost is gone, and a new stand takes its place",
  async () => {
    const { npc, home, stock } = dweller();
    await npc.wardrobe();
    const { at } = home.wardrobe;
    world.stand = null;
    stock.armor_stand = 1;
    assert.equal(await npc.wardrobe(), null);
    assert.deepEqual(home.wardrobe.at, at);
    assert.deepEqual(Object.keys(home.wardrobe.gear),
      ["pickaxe", "axe", "shovel", "hoe"]);
  });

test("without armor there is nothing to change into", async () => {
  const { npc, home } = dweller({ armor_stand: 1, golden_sword: 1 });
  assert.equal(npc.wardrobeText(), "");
  await npc.wardrobe();
  assert.equal(await npc.outfit(true), "no armor on my stand yet");
  assert.equal(home.wardrobe.armored, false);
  assert.match(npc.wardrobeText(), /You wear everyday clothes/);
});

test("whoever is called away while gear is made tries again", async () => {
  const { npc, home } = dweller({});
  npc.makeStation = async () => { npc.cancel = true; return "no"; };
  assert.match(await npc.wardrobeHome(DAY), /^interrupted/);
  assert.equal(home.dressedAt, undefined);
  let asked = 0;
  npc.makeStation = async () => { asked++; return "no"; };
  assert.equal(await npc.fetchGear(["stone_axe", "stone_hoe"]), null);
  assert.equal(asked, 0);
});

test("tools stay in the storehouse when the chest is missing or not loaded",
  async () => {
    const { npc, home, stock } = dweller();
    world.unloaded = true;
    assert.equal(await npc.wardrobe(),
      "put my chestplate, leggings, boots, sword away at home");
    world.unloaded = false;
    delete home.workshop;
    assert.equal(await npc.wardrobe(), null);
    assert.equal(stock.iron_pickaxe, 1);
  });

test("the wardrobe job sets the wardrobe up", async () => {
  const npc = { wardrobe: async () => "put my hoe away at home" };
  assert.equal(await EXTRA.wardrobe.call(npc), "put my hoe away at home");
  assert.match(npc.busy.label, /gear/);
});

test("the outfit job understands what a player asks for", () => {
  const asked = (text) => EXTRA.outfit.call(
    { outfit: (armored) => armored }, { text });
  assert.deepEqual(["Armor", "guard armour", "everyday", "armor off",
    undefined].map(asked), [true, true, false, false, undefined]);
});

test("new furniture stays off the armor stand", async () => {
  const { npc, home } = dweller();
  await npc.wardrobe();
  const { at } = home.wardrobe;
  assert.notDeepEqual(Object.values(npc.furnitureSpot().head), at);
  delete home.wardrobe;
  assert.deepEqual(Object.values(npc.furnitureSpot().head), at);
});

test("the armor stand looks into the room, its back to the wall",
  async () => {
    const ahead = { 0: [0, 1], 90: [-1, 0], 180: [0, -1], "-90": [1, 0] };
    // free are only lanes along one axis, three blocks wide
    for (const across of [(x) => x, (x, z) => z]) {
      const { npc, home } = dweller();
      const { blockName } = npc;
      npc.blockName = (x, y, z) => (Math.abs(across(x, z) - 4) > 1
        ? "stone" : blockName(x, y, z));
      await npc.wardrobe();
      const [x, y, z] = home.wardrobe.at;
      const [stepX, stepZ] = ahead[
        world.summoned[0].match(/Rotation:\[(-?\d+)f/)[1]];
      assert.deepEqual([npc.blockName(x + stepX, y, z + stepZ),
        npc.blockName(x - stepX, y, z - stepZ)], ["air", "stone"]);
    }
  });

test("an armor stand and leather armor have recipes, leather tools none",
  () => {
    const plenty = () => 64;
    assert.deepEqual(materialsFor("armor_stand", (item) =>
      ({ stick: 6, smooth_stone: 3 })[item] ?? 0)?.take,
    { stick: 6, smooth_stone: 3 });
    assert.deepEqual(materialsFor("leather_boots", plenty).take,
      { leather: 4 });
    assert.equal(materialsFor("leather_sword", plenty), null);
  });
