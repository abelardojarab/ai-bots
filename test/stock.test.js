// The storehouse's supplies: who counts them, who sends for them, and who
// gets them.
const test = require("node:test"), assert = require("node:assert/strict");
const world = {};
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none, writeJSON() {},
  chatLLM: async (...asked) => {
    world.asked.push(asked);
    return world.answer;
  },
  sleep: async () => {}, withTimeout: async (promise) => promise,
  rcon: async (command) => {
    world.sent.push(command);
    return world.refuse?.test(command) ? "Could not" : "Changed the block";
  } } };
const { Stock } = require("../lib/stock");
const { GATHER } = require("../lib/npc/stockkeeper");
const { Scheduler } = require("../lib/scheduler");
const { TownContext, setGlobalContext, getContext }
  = require("../lib/context");
const { methods, EXTRA } = require("../lib/npc");
const { stockLevels, roles } = require("../config/behaviors.json");
const LEVELS = { _about: "text",
  coal: { least: 20, ore: "coal", block: "coal_block" },
  iron_ingot: { least: 10, ore: "raw_iron", metal: "iron" } };

// Returns the stock keeper of a storehouse with items; room is how many
// items a deposit takes at most.
function keeper(items, { room = Infinity, gone = false } = {}) {
  world.sent = [];
  world.refuse = null;
  const did = [];
  const inventory = { refresh: async () => did.push("count"),
    count: (item) => items[item.replace(/^minecraft:/, "")] ?? 0,
    withdraw: async (item, count) => {
      if (gone) return { taken: 0 };
      items[item] -= count;
      return { taken: count };
    },
    deposit: async (item, count) => {
      assert.ok(count > 0, `${count} ${item} put in`);
      const put = Math.min(count, item === "coal" ? room : count);
      items[item] = (items[item] ?? 0) + put;
      return put;
    } };
  const context = new TownContext({ inventory, state: {},
    behaviors: { stockLevels: { ...LEVELS } },
    team: { addWork: ({ type, label }) => did.push(type, label) } });
  context.register("stock", new Stock(context));
  setGlobalContext(context);
  const npc = { ...methods, name: "Qwen",
    smeltOre: async (metal) => {
      did.push(metal);
      items.iron_ingot += items.raw_iron ?? 0;
      return "smelted";
    },
  };
  return { npc, did, items, stock: context.stock };
}

test("a supply below its least is short, the emptiest first", () => {
  const { stock } = keeper({ coal: 10, iron_ingot: 6 });
  assert.deepEqual(stock.shortages().map(({ item }) => item),
    ["coal", "iron_ingot"]);
  assert.equal(stock.text(), "Running out in the storehouse: "
    + "coal 10 of 20, iron_ingot 6 of 10");
  assert.equal(keeper({ coal: 20, iron_ingot: 10 }).stock.text(),
    "No supply is running out");
  assert.equal(new Stock({ behaviors: {} }).text(),
    "No supply is running out");
});

test("each chore calls the job that brings its supply", async () => {
  const did = [];
  const npc = new Proxy({}, { get: (_, name) =>
    (what) => did.push(what ? `${name} ${what}` : name) });
  for (const chore of Object.values(GATHER)) chore(npc);
  assert.deepEqual(did, ["milkCows", "collectProduce eggs",
    "collectProduce honey", "shearSheep", "farmCare", "bake", "goFishing"]);
  for (const name of ["milkCows", "collectProduce", "shearSheep", "farmCare",
    "bake", "goFishing"]) assert.equal(typeof methods[name], "function");
});

test("blocks are unpacked and metal smelted before anyone mines", async () => {
  const { npc, did, items } = keeper({ coal: 1, coal_block: 5, iron_ingot: 0,
    raw_iron: 10 });
  assert.equal(await EXTRA.refill.call(npc, { job: "metals" }),
    "metals: unpacked 27 coal; smelted");
  assert.deepEqual([items.coal, items.coal_block], [28, 2]);
  assert.deepEqual(did, ["count", "iron", "count", "count", "refill",
    "metals: unpacked 27 coal; smelted"]);
});

test("what is short after that is mined, and smelted", async () => {
  const { npc, did, items } = keeper({ coal: 1, iron_ingot: 5 });
  npc.mineTrip = async (trip) => {
    did.push(trip);
    items.raw_iron = 8;
    return "mined";
  };
  assert.equal(await npc.refillMetals(), "smelted; mined; smelted");
  assert.deepEqual(did.find((one) => one.wanted),
    { level: "upper", wanted: ["coal", "raw_iron"] });
  assert.equal(items.iron_ingot, 13);
});

test("who is called away stops, before the mine too", async () => {
  const { npc, did } = keeper({ coal: 1, iron_ingot: 0 });
  npc.mineTrip = async (trip) => did.push(trip);
  npc.smeltOre = async () => {
    did.push("smelted");
    npc.cancel = true;
  };
  npc.unpackBlocks = async () => did.push("unpacked");
  assert.equal(await npc.refill({ job: "metals" }), "stopped");
  assert.deepEqual(did, ["count", "unpacked", "smelted", "count"]);
  did.length = 0;
  await npc.refine();
  assert.deepEqual(did, ["count", "count"]);
});

test("a chore is done and logged", async () => {
  const { npc, did } = keeper({});
  npc.bake = async () => { did.push("bake"); };
  assert.equal(await npc.refill({ job: "bake" }), "bake: done");
  npc.farmCare = async () => "harvested 4";
  assert.equal(await npc.refill({ job: "farm" }), "farm: harvested 4");
  assert.deepEqual(did, ["bake", "count", "refill", "bake: done",
    "count", "refill", "farm: harvested 4"]);
});

test("the keeper only counts, and tells the mayor what a job can refill",
  async () => {
    const told = [];
    const { npc, did, stock } = keeper({ coal: 1, iron_ingot: 10 });
    const { behaviors, team } = stock.D;
    behaviors.roles = { mayor: "Gemini" };
    team.get = (name) => ({ enqueue: (task) => told.push(name, task) });
    const report = "Running out in the storehouse: coal 1 of 20";
    assert.equal(await EXTRA.keepstock.call(npc), report);
    assert.deepEqual(told, ["Gemini", { type: "supplies" }]);
    assert.deepEqual(did, ["count", "stock", report]);
    behaviors.stockLevels = { log: { least: 1 } };
    await npc.keepStock();
    assert.equal(told.length, 2, "no job brings logs");
    behaviors.stockLevels = { gold: { least: 1, metal: "gold" },
      hay: { least: 1, block: "hay_block" },
      flint: { least: 1, ore: "gravel" } };
    assert.deepEqual(stock.jobs(),
      [{ job: "metals", items: ["gold", "hay", "flint"] }]);
  });

test("the keeper counts by day, when it is due", () => {
  const send = ({ name = "Qwen", due = true, time = 6000 }) =>
    new Scheduler({
      team: { get: (who) => (who === name ? "keeper" : null),
        due: (key, minutes) => due && key === "stock" && minutes === 7 },
      behaviors: { roles: { stockKeeper: "Qwen" },
        schedules: { stockMinutes: 7 } } }).stockDuty(time);
  assert.deepEqual(send({}),
    { key: "stock", who: "keeper", task: { type: "keepstock" } });
  for (const not of [{ name: "Eve" }, { due: false }, { time: 18000 }]) {
    assert.equal(send(not), null);
  }
});

// Returns a mayor whose town is short of much, and its helpers with their
// tasks; levels are the supplies, by the chore that brings each.
function office(levels = { egg: "eggs", wheat: "farm", carrot: "farm",
  bread: "bake", cod: "fish" }) {
  const town = keeper({ coal: 20, iron_ingot: 10 });
  const helper = (name, paid) => ({ name, queue: [], busy: null,
    cfg: { paid, llm: { model: `${name}'s` } },
    bot: { entity: { position: { x: 1.2, z: 3 } } },
    enqueue(task) { this.queue.push(task); } });
  const helpers = [helper("Qwen"), helper("Mistral"), helper("Glimmer")];
  const mayor = Object.assign(town.npc, helper("Gemini", true));
  const { behaviors, team } = town.stock.D;
  behaviors.stockLevels = { ...LEVELS, log: { least: 1 },
    ...Object.fromEntries(Object.entries(levels).map(([item, chore]) =>
      [item, { least: 4, chore }])) };
  behaviors.advice = { from: "Glimmer" };
  Object.assign(team, { online: () => [mayor, ...helpers],
    get: (name) => helpers.find((npc) => npc.name === name) });
  Object.assign(world, { asked: [], answer: "{}" });
  return { ...town, mayor, helpers, behaviors, team };
}

test("the mayor gives out three jobs, as the adviser drafts it", async () => {
  const { mayor, helpers, stock, did } = office();
  world.answer = 'So: {"assign": {"1": "Mistral", "2": "Mistral", "3": "Eve"}}';
  const sent = "Mistral: eggs for egg; Mistral: farm for wheat, carrot; "
    + "Qwen: bake for bread";
  assert.equal(await EXTRA.supplies.call(mayor), sent);
  assert.deepEqual(helpers.map(({ queue }) => queue.map(({ job }) => job)),
    [["bake"], ["eggs", "farm"], []]);
  assert.deepEqual(helpers[0].queue,
    [{ type: "refill", job: "bake", duty: true }]);
  assert.equal(stock.sent, sent);
  assert.deepEqual(did, ["supplies", `sent for supplies: ${sent}`]);
  const [[llm, system, user]] = world.asked;
  assert.equal(llm.model, "Glimmer's");
  assert.match(system, /You are Glimmer, the adviser of Gemini/);
  assert.match(user, /2\. farm, for wheat, carrot\n[^]*Qwen at 1 3, free/);
});

test("a job that somebody has is not given again", async () => {
  const { mayor, helpers } = office({ egg: "eggs", wheat: "farm" });
  helpers[0].current = { type: "refill", job: "eggs" };
  helpers[1].queue.push({ type: "refill", job: "farm" });
  assert.equal(await mayor.assignSupplies(), "no supply job to give");
  helpers[1].queue = [{ type: "visit", job: "farm" }];
  assert.equal(await mayor.assignSupplies(), "Glimmer: farm for wheat");
});

test("nobody is sent to fish, or goes, within an hour of the last time",
  async () => {
    const { mayor, helpers } = office({ cod: "fish" }), minute = 60000;
    const [npc] = helpers, { state } = getContext();
    Object.assign(npc, { refill: mayor.refill, goFishing: () => "2 cod",
      bake: () => "3 bread" });
    state.fishedAt = Date.now() - 59 * minute;
    assert.equal(await mayor.assignSupplies(), "no supply job to give");
    assert.equal(await npc.refill({ job: "fish" }), "fish: just caught");
    assert.equal(await npc.refill({ job: "bake" }), "bake: 3 bread");
    state.fishedAt = Date.now() - 61 * minute;
    assert.match(await mayor.assignSupplies(), /: fish for cod$/);
    assert.equal(await npc.refill({ job: "fish" }), "fish: 2 cod");
  });

test("without helpers no job is given", async () => {
  const { mayor, team } = office();
  team.online = () => [mayor];
  assert.equal(await mayor.assignSupplies(), "no supply job to give");
  assert.equal(world.asked.length, 0);
});

test("the paid model is never asked for a draft", async () => {
  const { mayor, helpers, behaviors } = office();
  const plan = () => mayor.planHelpers("Short.", ["bake"], helpers);
  world.answer = '{"assign": {"1": "Qwen"}}';
  helpers[0].busy = { label: "at lunch" };
  assert.deepEqual(await plan(), { assign: { 1: "Qwen" } });
  assert.match(world.asked[0][2], /Qwen at 1 3, at lunch/);
  world.answer = "no idea";
  assert.deepEqual(await plan(), {});
  assert.equal(world.asked.length, 2);
  helpers[2].cfg.paid = true;
  assert.deepEqual(await plan(), {});
  helpers[2].cfg.paid = false;
  behaviors.advice.enabled = false;
  assert.deepEqual(await plan(), {});
  behaviors.advice = undefined;
  assert.deepEqual(await plan(), {});
  assert.equal(world.asked.length, 2);
  behaviors.advice = { from: "Glimmer", model: "big" };
  await plan();
  assert.equal(world.asked[2][0].model, "big");
});

test("nobody mines metal that waits to be smelted", async () => {
  const { npc, did, stock } = keeper({ coal: 11, iron_ingot: 5, raw_iron: 5 });
  npc.smeltOre = async () => "no coal";
  stock.D.behaviors.stockLevels.egg = { least: 4, chore: "eggs" };
  npc.mineTrip = async (trip) => did.push(trip);
  await npc.refillMetals();
  assert.deepEqual(did.find((one) => one.wanted).wanted, ["coal"]);
});

test("blocks without room for their items go back", async () => {
  const { npc, items } = keeper({ coal: 2, coal_block: 5 }, { room: 8 });
  const short = { item: "coal", block: "coal_block", count: 2, least: 20 };
  assert.equal(await npc.unpackBlocks(short), "unpacked 8 coal");
  assert.deepEqual([items.coal, items.coal_block], [10, 4]);
  const none = keeper({ coal_block: 0 });
  none.stock.D.inventory.withdraw = async () => assert.fail("nothing there");
  assert.equal(await none.npc.unpackBlocks(short), null);
  const full = keeper({ coal: 2, coal_block: 5 }, { room: 0 });
  assert.equal(await full.npc.unpackBlocks(short), null);
  assert.equal(full.items.coal_block, 5);
  const taken = keeper({ coal_block: 5 }, { gone: true });
  assert.equal(await taken.npc.unpackBlocks(short), null);
});

test("wanted ore around the tunnel is mined and its hole filled", async () => {
  const { npc } = keeper({});
  const blocks = { "1,2,3": "iron_ore", "4,5,6": "deepslate_copper_ore",
    "7,8,9": "stone", "2,2,2": "iron_ore" };
  const at = ({ x, y, z }) => ({ name: blocks[`${x},${y},${z}`] });
  const spots = Object.keys(blocks).map((key) => {
    const [x, y, z] = key.split(",").map(Number);
    return { x, y, z };
  });
  npc.bot = { blockAt: at, findBlocks: ({ matching }) => {
    assert.deepEqual(spots.map((spot) => matching(at(spot))),
      [true, true, false, true]);
    return spots;
  } };
  world.refuse = / 2 2 2 /;
  const got = { raw_iron: 1 };
  const mine = () => npc.mineVeins(["raw_iron", "raw_copper"], "stone", got);
  await mine();
  assert.deepEqual(got, { raw_iron: 2, raw_copper: 3 });
  assert.deepEqual(world.sent, ["setblock 1 2 3 stone",
    "setblock 4 5 6 stone", "setblock 2 2 2 stone"]);
  npc.cancel = true;
  await mine();
  assert.equal(world.sent.length, 3);
});

test("a trip for what is short mines the ore around its end", async () => {
  const { npc } = keeper({});
  const ore = { x: -260, y: 20, z: 70 };
  Object.assign(npc, { say: async () => {}, tryGoto: async () => true,
    bot: { entity: {}, waitForChunksToLoad: async () => {}, swingArm() {},
      findBlocks: () => [ore],
      blockAt: (at) => (at === ore ? { name: "iron_ore" } : null) } });
  const trip = { level: "upper", arg: 8 };
  assert.match(await npc.mineTrip(trip), /no ore this time/);
  assert.match(await npc.mineTrip({ ...trip, wanted: ["raw_iron"] }),
    /Haul: 1 raw iron/);
});

test("a mining run clamps its first positive number to 8-64", async () => {
  const { npc } = keeper({}), said = [], say = async (text) => said.push(text);
  Object.assign(npc, { say, tryGoto: say, bot: { entity: {}, swingArm() {},
    findBlocks: () => [], blockAt: () => null, waitForChunksToLoad: say } });
  for (const [arg, blocks] of [["mine 64 coal, diamonds", 64], ["48, coal", 48],
    ["20", 20], ["-5 coal", 32], ["iron64", 32], ["64iron", 32], ["200", 64],
    ["3", 8], ["0, 48 coal", 48]])
    assert.match((said.length = 0, await npc.mineTrip({ arg }), said.join()),
      RegExp(`\\(${blocks} blocks`));
});

test("a mining run with no number takes the settings' length", async () => {
  const { npc } = keeper({}), said = [];
  const say = async (text) => said.push(text);
  getContext().behaviors.mining = { blocksPerTrip: 48 };
  Object.assign(npc, { say, tryGoto: say, bot: { entity: {}, swingArm() {},
    findBlocks: () => [], blockAt: () => null, waitForChunksToLoad: say } });
  await npc.mineTrip({ arg: "coal" });
  assert.match(said.join(), /\(48 blocks/);
});

test("a fishing trip takes the first number asked for, 1 to 4", async () => {
  setGlobalContext(new TownContext({ state: {}, team: { addWork() {} },
    behaviors: { fishing: { at: [0, 0, 0] } } }));
  const fished = [], npc = { ...methods, say: async () => {},
    fishByHand: async (minutes) => (fished.push(minutes), {}),
    current: { type: "fish" } };
  for (const text of ["12 minutes", "3 minutes, 2 rods", undefined]) {
    await EXTRA.fish.call(npc, { text });
  }
  await npc.goFishing(-2);
  await npc.goFishing("soon");
  assert.deepEqual(fished, [4, 3, 1, 1, 1]);
});

test("the settings name a keeper, ores and chores", () => {
  assert.ok(roles.stockKeeper);
  const { oreDrop } = require("../lib/npc/stewardship");
  for (const [item, { least, ore, chore }] of Object.entries(stockLevels)) {
    if (item === "_about") continue;
    assert.ok(least > 0);
    if (chore) assert.equal(typeof GATHER[chore], "function", item);
    if (!ore) continue;
    assert.equal(oreDrop(`${ore.replace("raw_", "")}_ore`)[0], ore);
  }
});
