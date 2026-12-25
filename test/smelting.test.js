// Smelting raw iron, by itself and for the town guard.
const test = require("node:test"), assert = require("node:assert/strict");
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none, writeJSON() {},
  sleep: async () => {}, rcon: async () => "" } };
const { TownContext, setGlobalContext } = require("../lib/context");
const { methods, EXTRA } = require("../lib/npc");
const NONE = "needs 8 raw iron and a piece of coal";

// Returns an NPC with a storehouse of stock, whose counts are those of the
// last refresh; options replaces parts of the inventory, others of the NPC.
function smith(stock, options = {}, others = {}) {
  const did = [];
  let counted = {};
  const inventory = { refresh: async () => { counted = { ...stock }; },
    count: (item) => counted[item] ?? 0,
    withdraw: async (item, count) => {
      assert.ok(count > 0 && count <= stock[item], `${count} ${item} taken`);
      stock[item] -= count;
      return { taken: count };
    },
    deposit: async (item, count) => {
      assert.ok(count > 0, `${count} ${item} put back`);
      stock[item] = (stock[item] ?? 0) + count;
      return count;
    }, ...options };
  setGlobalContext(new TownContext({ inventory,
    golems: { muster: async () => did.push("muster") },
    team: { addWork: ({ type }) => did.push(type) },
    behaviors: { workshop: { furnace: [1, 2, 3] } } }));
  return { did, inventory, npc: { ...methods, name: "Glimmer",
    workAt: async () => did.push("oven"), ...others } };
}

test("eight raw iron take one coal, at most 128 in one go", async () => {
  for (const [raw, coal, ingots] of [[248, 81, 128], [20, 81, 16],
    [100, 2, 16], [8, 1, 8], [7, 81, 0], [64, 0, 0]]) {
    const stock = { raw_iron: raw, coal };
    const { npc, did, inventory } = smith(stock);
    assert.equal(await npc.smeltIron(),
      ingots ? `smelted ${ingots} iron ingots` : NONE);
    assert.equal(inventory.count("iron_ingot"), ingots);
    assert.deepEqual(stock, ingots ? { raw_iron: raw - ingots,
      coal: coal - ingots / 8, iron_ingot: ingots } : { raw_iron: raw, coal });
    assert.deepEqual(did, ingots ? ["oven", "smelt"] : []);
  }
});

test("ingots without room go back as raw iron", async () => {
  const stock = { raw_iron: 64, coal: 8 };
  const { npc } = smith(stock, { deposit: async (item, count) => {
    const put = item === "iron_ingot" ? 10 : count;
    stock[item] = (stock[item] ?? 0) + put;
    return put;
  } });
  assert.equal(await npc.smeltIron(), "smelted 10 iron ingots");
  assert.deepEqual(stock, { raw_iron: 54, coal: 6, iron_ingot: 10 });
});

test("a cancelled job puts everything back", async () => {
  const stock = { raw_iron: 64, coal: 8 };
  const { npc, did } = smith(stock, {}, { cancel: true });
  assert.equal(await npc.smeltIron(), "smelted nothing");
  assert.deepEqual(stock, { raw_iron: 64, coal: 8 });
  assert.deepEqual(did, ["oven"]);
});

test("copper is smelted like iron, and the raw iron stays", async () => {
  const stock = { raw_copper: 20, raw_iron: 64, coal: 8 };
  assert.equal(await smith(stock).npc.smeltOre("copper"),
    "smelted 16 copper ingots");
  assert.deepEqual(stock,
    { raw_copper: 4, raw_iron: 64, coal: 6, copper_ingot: 16 });
});

test("copper that is not smelted goes back as raw copper", async () => {
  const stock = { raw_copper: 64, coal: 8 };
  const { npc } = smith(stock, {}, { cancel: true });
  await npc.smeltOre("copper");
  assert.deepEqual(stock, { raw_copper: 64, coal: 8 });
});

test("the coal goes back when the raw iron is gone or out of reach",
  async () => {
    const late = async () => { throw new Error("timed out"); };
    for (const gone of [async () => ({ taken: 0 }), late]) {
      const stock = { raw_iron: 64, coal: 0 };
      const { npc, did } = smith(stock, { count: () => 64,
        withdraw: async (item) => (item === "coal" ? { taken: 8 } : gone()) });
      if (gone === late) await assert.rejects(npc.smeltIron(), /timed out/);
      else assert.equal(await npc.smeltIron(), NONE);
      assert.equal(stock.coal, 8);
      assert.deepEqual(did, []);
    }
  });

test("nothing is smelted when the coal is gone", async () => {
  const { npc, did } = smith({}, { count: () => 64, withdraw: async (item) => {
    assert.equal(item, "coal");
    return { taken: 0 };
  } });
  assert.equal(await npc.smeltIron(), NONE);
  assert.deepEqual(did, []);
});

test("the guard's iron is smelted first when it is short", async () => {
  for (const [ingots, did] of [[35, ["oven", "smelt", "muster", "guard"]],
    [36, ["muster", "guard"]]]) {
    const guard = smith({ raw_iron: 64, coal: 8, iron_ingot: ingots });
    await guard.npc.directGuard();
    assert.deepEqual(guard.did, did);
  }
});

test("a cancelled guard round stops before the golems", async () => {
  const stopped = smith({}, {}, { cancel: true });
  assert.equal(await stopped.npc.directGuard(), "stopped");
  assert.deepEqual(stopped.did, []);
});

test("smelting is a job and a part of the day's agenda", async () => {
  const job = { smeltIron: async () => "smelted" };
  assert.equal(await EXTRA.smelt.call(job), "smelted");
  assert.deepEqual(job.busy, { label: "smelting iron" });
  assert.equal(await EXTRA.agenda.call(job,
    { slot: { label: "iron", do: "smelt" } }), "smelted");
});
