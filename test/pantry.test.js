// The NPCs' pantries: shopping, cooking ahead, meals to carry, and guests.
const test = require("node:test"), assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
let world;
const REPLACE = new RegExp("^item replace (?:block (\\S+ \\S+ \\S+) container"
  + "|entity (\\S+) inventory)\\.(\\d+) with minecraft:(\\S+) ?(\\d*)$");
// Answers the commands as the server does: world.chests holds the slots of
// each chest ({ slot: [item, count] }), world.bags those of each NPC.
// A command that world.refuse matches fails.
async function rcon(command) {
  let match;
  if (world.refuse?.test(command)) return "That position is not loaded";
  if ((match = command.match(/^data get block (\S+ \S+ \S+) Items$/))) {
    return `${match[1]} has the following block data: [${
      Object.entries(world.chests[match[1]]).map(
        ([slot, [item, count, components]]) => `{Slot: ${slot}b, `
          + `id: "minecraft:${item}", count: ${count}${components
            ? `, components: ${components}` : ""}}`).join(", ")}]`;
  }
  if ((match = command.match(/^data get entity (\S+) Inventory$/))) {
    return `${match[1]} has the following entity data: [${
      Object.entries(world.bags[match[1]]).map(([slot, [item, count]]) =>
        `{Slot: ${Number(slot) + 9}b, id: "minecraft:${item}", `
          + `count: ${count}}`).join(", ")}]`;
  }
  if ((match = command.match(REPLACE))) {
    const [, chest, npc, slot, item, count] = match;
    const slots = chest ? world.chests[chest] : world.bags[npc];
    if (item === "air") delete slots[slot];
    else slots[slot] = [item, Number(count)];
    return "Replaced a slot";
  }
  if ((match = command.match(/^clear (\S+) minecraft:(\S+) (\d+)$/))) {
    const [, npc, item, count] = match, bag = world.bags[npc];
    const slot = Object.keys(bag).find((key) => bag[key][0] === item);
    if (!slot) return "No items were found";
    const taken = Math.min(Number(count), bag[slot][1]);
    if (!(bag[slot][1] -= taken)) delete bag[slot];
    return `Removed ${taken} item(s) from player ${npc}`;
  }
  if (/^data get entity v-1 Pos/.test(command)) {
    return world.lost ? "No entity was found" : "data: [9.5d, 69.0d, -8.5d]";
  }
  world.sent.push(command);
  return "";
}
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none, writeJSON() {},
  sleep: async () => {}, rcon } };
const { TownContext, getGlobalContext, setGlobalContext } =
  require("../lib/context");
const { methods } = require("../lib/npc");
const HOMES = { Qwen: 0, Glimmer: 100 };

// Returns the two NPCs, each in its house with a barrel that has the food
// given for Qwen's, and the storehouse's stock.
function town(food = {}, stock = {}) {
  world = { chests: {}, bags: { Qwen: {}, Glimmer: {} }, sent: [] };
  const state = { houses: {} }, npcs = {}, did = [];
  const count = (id) => stock[id] ?? 0;
  for (const [name, x] of Object.entries(HOMES)) {
    state.houses[name] = { inside: { x, y: 70, z: 0 },
      furniture: { barrel: [x + 1, 70, 0] } };
    world.chests[`${x + 1} 70 0`] = {};
    const bag = world.bags[name];
    npcs[name] = { ...methods, name, say: async (text) => did.push(text),
      hold: async () => {}, blockName: () => "barrel",
      workAt: async () => did.push("cook"),
      bot: { entity: { position: new Vec3(x, 70, 0) }, consume: async () => {},
        inventory: { items: () => Object.values(bag)
          .map(([item, held]) => ({ name: item, count: held })) } },
      emptyBag: async () => did.push("empty bag"),
      walkRoute: async (to) => {
        did.push(`walk ${Math.floor(to.x)}`);
        npcs[name].bot.entity.position = new Vec3(to.x, to.y, to.z);
      } };
  }
  Object.entries(food).forEach(([item, much], slot) => {
    world.chests["1 70 0"][slot] = [item, much];
  });
  setGlobalContext(new TownContext({ state, saveState() {},
    behaviors: { workshop: { crafting_table: [-50, 69, 100] } },
    villagers: { list: () => [
      { name: "Bob", uuid: "v-1", home: { x: 9, y: 69, z: -9 } },
      { name: "Kid", uuid: "v-2", home: { x: 9, y: 69, z: 0 }, isBaby: true },
      { name: "Far", uuid: "v-3", home: { x: 49, y: 69, z: 0 } }] },
    team: { addWork() {}, online: () => Object.values(npcs),
      get: (name) => npcs[name] },
    inventory: { refresh: async () => {}, count,
      withdraw: async (id, much) => {
        assert.ok(much > 0);
        const taken = Math.min(much, count(id));
        stock[id] = count(id) - taken;
        return { taken };
      },
      deposit: async (id, much) => {
        const item = id.replace("minecraft:", "");
        stock[item] = count(item) + much;
      } } }));
  return { npc: npcs.Qwen, other: npcs.Glimmer, state, stock, did };
}
const always = () => 0, never = () => 0.99;
// Returns random numbers one after the other.
const rolls = (...numbers) => () => numbers.shift();

test("shopping brings a week of food home, a quarter of the stock at most",
  async () => {
    const { npc, stock, did } = town({ wheat: 5 },
      { wheat: 400, potato: 40, cod: 3, beef: 100 });
    assert.equal(await npc.shopForPantry(),
      "brought home 19 wheat, 10 potato, 7 beef for the week");
    assert.deepEqual(await npc.pantryFood(),
      { wheat: 24, potato: 10, beef: 7 });
    assert.deepEqual(stock, { wheat: 381, potato: 30, cod: 3, beef: 93 });
    assert.deepEqual(did, ["walk 0", "walk -50", "empty bag", "walk 0"]);
    assert.deepEqual(world.bags.Qwen, {}, "nothing stays in the bag");
    assert.equal(await npc.shopForPantry(), null, "enough for two days");
  });

test("food that fits neither bag nor pantry goes back into the storehouse",
  async () => {
    const { npc, stock } = town({}, { wheat: 400 });
    const pantry = world.chests["1 70 0"], bag = world.bags.Qwen;
    for (let slot = 0; slot < 27; slot++) pantry[slot] = ["egg", 16];
    assert.equal(await npc.shopForPantry(), null);
    assert.equal(stock.wheat, 400);
    for (let slot = 0; slot < 27; slot++) bag[slot] = ["dirt", 1];
    assert.equal(await npc.shopForPantry(), null);
    assert.equal(stock.wheat, 400);
  });

test("the pantry changes by whole amounts, or not at all", async () => {
  const { npc } = town({ potato: 60 });
  assert.equal(await npc.changePantry("potato", -61), false);
  assert.equal(await npc.changePantry("potato", 10), true);
  assert.deepEqual(world.chests["1 70 0"],
    { 0: ["potato", 64], 1: ["potato", 6] });
  assert.equal(await npc.changePantry("potato", -70), true);
  assert.deepEqual(world.chests["1 70 0"], {});
});

test("a pantry that cannot be read or written does not change", async () => {
  const { npc, state } = town({ potato: 60 });
  const kept = { 0: ["potato", 60] };
  for (const refuse of [/^data get block/, /^item replace/]) {
    world.refuse = refuse;
    assert.equal(await npc.changePantry("potato", 1), false, refuse);
    assert.deepEqual(world.chests["1 70 0"], kept);
  }
  world.refuse = null;
  state.houses.Qwen.furniture = {};
  assert.equal(await npc.changePantry("potato", 1), false, "no pantry");
  assert.deepEqual(await npc.pantryFood(), {});
});

test("an item with a name of its own is not used as food", async () => {
  const { npc } = town();
  world.chests["1 70 0"][0] = ["potato", 5, '{"minecraft:custom_name": "P"}'];
  assert.deepEqual(await npc.pantryFood(), {});
  assert.equal(await npc.changePantry("potato", -1), false);
  assert.equal(await npc.changePantry("potato", 1), true);
  assert.deepEqual([world.chests["1 70 0"][0][1], world.chests["1 70 0"][1]],
    [5, ["potato", 1]]);
});

test("without a barrel the chest is the pantry", async () => {
  const { npc, state } = town({ potato: 3 });
  state.houses.Qwen.furniture = { chest: [1, 70, 0] };
  npc.blockName = () => "chest";
  assert.deepEqual(await npc.pantryFood(), { potato: 3 });
});

test("nothing goes into a bag the server does not show or change",
  async () => {
    const { npc } = town();
    for (const refuse of [/^data get entity/, /^item replace entity/]) {
      world.refuse = refuse;
      assert.equal(await npc.pack("bread", 1), false, refuse);
    }
    assert.deepEqual(world.bags.Qwen, {});
  });

test("shopping stops when it is called away", async () => {
  const { npc, stock } = town({}, { wheat: 400 });
  npc.emptyBag = async () => { npc.cancel = true; };
  assert.equal(await npc.shopForPantry(), null);
  assert.equal(stock.wheat, 400);
});

test("without a pantry or a house it neither shops nor cooks",
  async () => {
    const { npc, stock, state } = town({}, { wheat: 400 });
    state.houses.Qwen.furniture = {};
    assert.equal(await npc.shopForPantry(), null);
    assert.equal(await npc.cookAhead(), null);
    delete state.houses.Qwen.inside;
    assert.equal(await npc.shopForPantry(), null);
    assert.equal(await npc.cookAhead(), null);
    assert.equal(stock.wheat, 400);
  });

test("what the pantry has more than enough of stays there", async () => {
  const { npc, stock } = town({ potato: 40 }, { wheat: 400, potato: 400 });
  assert.equal(await npc.shopForPantry(),
    "brought home 24 wheat for the week");
  assert.equal(stock.potato, 400);
});

test("cooking makes the next three meals from the pantry", async () => {
  const { npc } = town({ wheat: 7, cod: 1, beef: 2 });
  npc.inviteSomeone = () => null;
  assert.equal(await npc.cookAhead(),
    "cooked 1 bread, 1 cooked cod, 1 cooked beef for tomorrow");
  assert.deepEqual(await npc.pantryFood(),
    { wheat: 4, bread: 1, cooked_cod: 1, cooked_beef: 1, beef: 1 });
  assert.equal(await npc.cookAhead(), null, "all is there already");
  npc.inviteSomeone = () => ({ name: "Bob" });
  assert.equal(await npc.cookAhead(),
    "cooked 1 cooked beef for tomorrow, also for Bob");
});

test("nobody is invited when there is nothing left to share", async () => {
  const { npc } = town({ wheat: 3, cod: 1, beef: 1 });
  npc.inviteSomeone = () => assert.fail("invited");
  assert.equal(await npc.cookAhead(),
    "cooked 1 bread, 1 cooked cod, 1 cooked beef for tomorrow");
  assert.equal(await npc.cookAhead(), null);
});

test("a second dinner that is ready is shared with a guest", async () => {
  const { npc } = town({ bread: 1, cooked_cod: 1, cooked_beef: 2 });
  let asked = 0;
  npc.inviteSomeone = () => { asked++; return { name: "Bob" }; };
  assert.equal(await npc.cookAhead(), null, "nothing is left to cook");
  assert.equal(asked, 1);
});

test("what finds no room in the pantry or the bag stays in the pantry",
  async () => {
    const { npc } = town({ wheat: 4 });
    npc.inviteSomeone = () => null;
    for (let slot = 1; slot < 27; slot++) {
      world.chests["1 70 0"][slot] = ["egg", 16];
    }
    assert.equal(await npc.cookAhead(), null);
    assert.equal((await npc.pantryFood()).wheat, 4);
    delete world.chests["1 70 0"][26];
    world.chests["1 70 0"][0] = ["cooked_cod", 1];
    for (let slot = 0; slot < 27; slot++) world.bags.Qwen[slot] = ["egg", 1];
    assert.equal(await npc.packMeals(never), null, "a full bag");
    assert.equal((await npc.pantryFood()).cooked_cod, 1);
  });

test("cooking that is interrupted uses nothing up", async () => {
  const { npc } = town({ wheat: 3 });
  npc.inviteSomeone = () => null;
  npc.workAt = async () => { npc.cancel = true; };
  assert.equal(await npc.cookAhead(), null);
  assert.deepEqual(await npc.pantryFood(), { wheat: 3 });
});

test("an NPC carries lunch and dinner, and eats them where it is",
  async () => {
    const { npc, did } = town({ cooked_cod: 1, cooked_beef: 1 });
    assert.equal(await npc.packMeals(always), null, "it rather comes home");
    assert.equal(await npc.packMeals(never),
      "took cooked cod and cooked beef along");
    assert.deepEqual(await npc.pantryFood(), {});
    npc.bot.entity.position = new Vec3(300, 70, 0);
    npc.keepPantry = async () => "";
    assert.equal(await npc.eatMeal("lunch"), "had cooked cod for lunch");
    assert.equal(await npc.eatMeal("dinner"), "had cooked beef for dinner");
    assert.deepEqual([did, world.bags.Qwen], [[], {}]);
  });

test("without food along it eats at home if near, else the storehouse's",
  async () => {
    const { npc, stock, did } = town({ baked_potato: 1 }, { bread: 1 });
    npc.keepPantry = async () => "";
    npc.bot.entity.position = new Vec3(41, 70, 0);
    assert.equal(await npc.eatMeal("lunch"), "had bread for lunch");
    npc.bot.entity.position = new Vec3(40, 70, 0);
    assert.equal(await npc.eatMeal("lunch"), "had baked potato for lunch");
    assert.deepEqual([did, stock.bread, await npc.pantryFood()],
      [["walk 0"], 0, {}]);
  });

test("near an empty pantry it eats the storehouse's, not at home",
  async () => {
    const { npc, did } = town({ wheat: 9 }, { bread: 1 });
    npc.keepPantry = async () => "";
    assert.equal(await npc.eatMeal("lunch"), "had bread for lunch");
    assert.deepEqual(did, []);
  });

test("a baked potato is a breakfast too", async () => {
  const { npc } = town({ baked_potato: 1 });
  npc.keepPantry = async () => "";
  assert.equal(await npc.eatMeal("breakfast"),
    "had baked potato for breakfast");
});

test("a food that cannot be eaten goes back to where it was", async () => {
  const { npc } = town({ cooked_cod: 1 });
  npc.keepPantry = async () => "";
  npc.bot.consume = async () => { throw new Error("no"); };
  await npc.eatMeal("lunch");
  assert.deepEqual(await npc.pantryFood(), { cooked_cod: 1 });
  await npc.packMeals(never);
  await npc.eatMeal("lunch");
  assert.deepEqual(world.bags.Qwen, { 0: ["cooked_cod", 1] });
});

test("a guest is another NPC or a grown villager who lives near", () => {
  const { npc, other, state } = town();
  assert.equal(npc.inviteSomeone(false, never), null);
  assert.deepEqual(npc.inviteSomeone(false, rolls(0, 0.9, 0.9)),
    { name: "Bob", uuid: "v-1" });
  assert.equal(npc.inviteSomeone(false, never).name, "Bob", "still invited");
  assert.equal(other.inviteSomeone(false, rolls(0, 0.9)), null,
    "no other villager lives near, and Qwen has a guest");
  state.dinners = {};
  assert.deepEqual(npc.inviteSomeone(false, always), { name: "Glimmer" });
  assert.equal(other.inviteSomeone(false, always), null,
    "it is a guest itself");
});

test("who is invited after dinner comes on the next day", async () => {
  const { npc, other, state } = town({ cooked_beef: 3 });
  state.dinners = { Qwen: { name: "Bob", over: true } };
  assert.equal(npc.inviteSomeone(false, always), null, "too late for today");
  assert.equal(npc.inviteSomeone(true, always).name, "Glimmer");
  assert.equal(state.dinners.Qwen.name, "Bob");
  assert.equal(other.hostTonight(), undefined);
  assert.doesNotMatch(npc.pantryText(), /invited/);
  npc.packMeals = other.packMeals = async () => null;
  // whoever has breakfast first, even the guest
  await other.keepPantry("breakfast", never);
  assert.equal(other.hostTonight(), "Qwen");
  assert.match(npc.pantryText(),
    /^Your pantry is at 1 70 0 .*Glimmer is invited to your dinner tonight/);
  await npc.keepPantry("breakfast", never);
  assert.equal(other.hostTonight(), "Qwen", "a dinner to come stays");
  npc.shopForPantry = npc.cookAhead = async () => null;
  await npc.keepPantry("dinner", never);
  assert.equal(other.hostTonight(), "Qwen", "it may be late");
  await other.keepPantry("breakfast", never);
  assert.deepEqual([state.dinners, state.invitations], [{}, {}],
    "it does not come twice");
  assert.match(npc.pantryText(), /go home for them\.$/);
});

test("a guest eats at its host's house, from its host's pantry", async () => {
  const { npc, other, state, did } = town({ cooked_beef: 2 });
  state.dinners = { Qwen: { name: "Glimmer" } };
  other.keepPantry = npc.keepPantry = async () => "";
  npc.bot.entity.position = new Vec3(300, 70, 0);
  await npc.eatMeal("dinner");
  assert.deepEqual(did, ["walk 0"], "the host goes home");
  assert.equal(await other.eatMeal("dinner"), "had cooked beef for dinner");
  assert.deepEqual(did.slice(1),
    ["walk 0", "Thank you for having me, Qwen!"]);
  assert.deepEqual(await npc.pantryFood(), {});
  assert.equal(other.hostTonight(), undefined, "it has been there");
});

test("a guest that has eaten does not come again the next day", () => {
  const { npc, state } = town();
  state.dinners = { Qwen: { name: "Glimmer", eaten: true } };
  assert.equal(npc.inviteSomeone(false, always), null);
  assert.doesNotMatch(npc.pantryText(), /invited/);
  npc.startDay();
  assert.deepEqual(state.dinners, {});
});

test("nobody has two dinners: the newer invitation counts", () => {
  const { npc, state } = town();
  const late = { Qwen: { name: "Glimmer" } };
  for (const [host, name, stays] of [["Eve", "Glimmer", false],
    ["Eve", "Qwen", false], ["Glimmer", "Eve", false],
    ["Eve", "Bob", true]]) {
    state.dinners = late;
    state.invitations = { [host]: { name } };
    npc.startDay();
    assert.deepEqual(state.dinners,
      { ...(stays ? late : {}), [host]: { name } });
  }
});

test("a host whose dinner is over eats where it is", async () => {
  const { npc, state, did } = town({}, { bread: 1 });
  state.dinners = { Qwen: { name: "Glimmer", over: true } };
  npc.keepPantry = async () => "";
  npc.bot.entity.position = new Vec3(300, 70, 0);
  await npc.eatMeal("dinner");
  assert.deepEqual(did, []);
});

test("a guest whose host has nothing eats from the storehouse", async () => {
  const { other, state, stock } = town({}, { cooked_beef: 1 });
  state.dinners = { Qwen: { name: "Glimmer" } };
  other.keepPantry = async () => "";
  assert.equal(await other.eatMeal("dinner"), "had cooked beef for dinner");
  assert.equal(stock.cooked_beef, 0);
});

test("hosts and guests carry only their lunch along", async () => {
  const { npc, other, state } = town({ cooked_cod: 1, cooked_beef: 2 });
  world.chests["101 70 0"] = { 0: ["cooked_cod", 1], 1: ["cooked_beef", 1] };
  state.dinners = { Qwen: { name: "Glimmer" } };
  for (const one of [npc, other]) {
    assert.equal(await one.packMeals(never), "took cooked cod along");
  }
});

test("a host eats the dinner it carries, and its guest's stays", async () => {
  const { npc, state, did } = town({ cooked_beef: 1 });
  world.bags.Qwen[0] = ["cooked_beef", 1];
  state.dinners = { Qwen: { name: "Glimmer" } };
  npc.keepPantry = async () => "";
  npc.bot.entity.position = new Vec3(300, 70, 0);
  await npc.eatMeal("dinner");
  assert.deepEqual([did, world.bags.Qwen, await npc.pantryFood()],
    [["walk 0"], {}, { cooked_beef: 1 }]);
});

test("a villager is invited, fed and thanked, and goes back", async () => {
  const { npc, state, did } = town({ cooked_beef: 1 });
  const invite = () => {
    state.dinners = { Qwen: { name: "Bob", uuid: "v-1" } };
  };
  assert.equal(await npc.hostVillager(always), null, "nobody is invited");
  invite();
  assert.equal(await npc.hostVillager(always),
    "had Bob over for cooked beef");
  assert.deepEqual(did, ["Bob, would you like to have dinner with me?",
    "cook", "Thank you for coming, Bob!"]);
  assert.deepEqual(world.sent.filter((line) => line.startsWith("tp")),
    ["tp v-1 0.5 70 0.5", "tp v-1 9.5 69.0 -8.5"]);
  assert.deepEqual([await npc.pantryFood(), state.dinners], [{}, {}]);
  world.sent.length = 0;
  invite();
  assert.match(await npc.hostVillager(always), /^had nothing left/);
  world.chests["1 70 0"][0] = ["cooked_beef", 1];
  world.refuse = /^item replace/;
  invite();
  assert.match(await npc.hostVillager(always), /^had nothing left/);
  world.refuse = null;
  invite();
  assert.match(await npc.hostVillager(never), /could not come/);
  world.lost = true;
  invite();
  assert.match(await npc.hostVillager(always), /not at home/);
  assert.deepEqual(world.sent, []);
});

test("a host says nothing to a villager who declines or is away", async () => {
  const { npc, state, did } = town();
  const invite = () => {
    state.dinners = { Qwen: { name: "Bob", uuid: "v-1" } };
    return npc.hostVillager(never);
  };
  assert.match(await invite(), /could not come/);
  world.lost = true;
  assert.match(await invite(), /not at home/);
  assert.deepEqual([did, world.sent], [[], []]);
});

test("a villager and its food go back when the dinner fails", async () => {
  const { npc, state } = town({ cooked_beef: 1 });
  state.dinners = { Qwen: { name: "Bob", uuid: "v-1" } };
  npc.workAt = async () => { throw new Error("gone"); };
  await assert.rejects(npc.hostVillager(always), /gone/);
  assert.deepEqual(await npc.pantryFood(), { cooked_beef: 1 });
  assert.equal(world.sent.at(-1), "tp v-1 9.5 69.0 -8.5");
});

// Returns a town whose Qwen only records in did what it would do.
function recorder() {
  const { npc, state } = town(), did = [];
  for (const name of ["packMeals", "hostVillager", "shopForPantry",
    "cookAhead"]) {
    npc[name] = async (argument) => {
      did.push(argument === undefined ? name : `${name} ${argument}`);
      return name;
    };
  }
  return { npc, state, did };
}

test("it cooks once a day, after the meal it picks at breakfast", async () => {
  const { npc, state, did } = recorder();
  assert.equal(await npc.keepPantry("breakfast", () => 0.5), "packMeals");
  assert.equal(await npc.keepPantry("lunch"), "cookAhead");
  assert.equal(await npc.keepPantry("dinner"), "hostVillager; shopForPantry");
  delete state.houses.Qwen.cooksAfter;
  await npc.keepPantry("dinner");
  assert.deepEqual(did, ["packMeals", "cookAhead false", "hostVillager",
    "shopForPantry", "hostVillager", "shopForPantry", "cookAhead true"]);
});

test("far from home, called away or homeless it does less", async () => {
  const { npc, state, did } = recorder();
  npc.bot.entity.position = new Vec3(300, 70, 0);
  assert.equal(await npc.keepPantry("breakfast", never), null);
  npc.cancel = true;
  await npc.keepPantry("dinner");
  assert.deepEqual(did, ["hostVillager"]);
  delete state.houses.Qwen;
  assert.equal(await npc.keepPantry("dinner"), null);
  assert.equal(npc.pantryText(), "");
});

test("going into a house is not the walk home, and needs a house",
  async () => {
    const { npc, state, did } = town();
    getGlobalContext().houseEntrance = () => ({ x: 7, y: 69, z: 0 });
    await npc.goHome();
    assert.equal(await npc.goInsideHome(), true);
    assert.deepEqual(did, ["walk 7", "walk 0"]);
    // a guest whose host has no house to go into eats elsewhere
    state.houses.Glimmer.inside = undefined;
    state.dinners = { Glimmer: { name: "Qwen" } };
    npc.bot.entity.position = new Vec3(300, 70, 0);
    assert.equal(await npc.mealPlace("dinner", ["bread"]), null);
    assert.equal(state.dinners.Glimmer.eaten, undefined);
    delete state.houses.Qwen;
    await npc.goHome();
    assert.equal(await npc.goInsideHome(), false);
    assert.deepEqual(did, ["walk 7", "walk 0"]);
  });
