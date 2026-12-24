// A villager without a workstation: the check gives one out of the
// storehouse or asks for it, and the NPC on its rounds makes it. A stub
// takes lib/core.js's place (it needs the live secrets); its world is a
// stone floor at y 68 with air above, or all stone when solid is set;
// blocked keeps a block from being set.
const test = require("node:test");
const assert = require("node:assert/strict");
const sent = [];
let solid = false, blocked = false;
require.cache[require.resolve("../lib/core")] = { exports: {
  log: () => {}, sleep: async () => {}, readJSON: (_, fallback) => fallback,
  writeJSON: () => {},
  rcon: async (command) => {
    sent.push(command);
    if (/^setblock/.test(command)) {
      return blocked ? "Could not set the block" : "Changed the block at 1";
    }
    const [, y, what] = command
      .match(/^execute if block \S+ (\S+) \S+ (\S+)$/) ?? [];
    return what === "#minecraft:air" && y > 68 && !solid ? "Test passed" : "";
  } } };
const { setGlobalContext } = require("../lib/context");
const { Villagers } = require("../lib/villagers");
const { activitiesMethods } = require("../lib/npc/activities");

// Returns an inventory of stock ({ item: count }) that notes its use; no
// item named full can be stored.
const store = (stock, full = null) => ({ used: [],
  async refresh() { this.used.push("refresh"); },
  count: (item) => stock[item] ?? 0,
  async withdraw(item, count) {
    this.used.push([item, -count]);
    return { taken: Math.min(count, stock[item.split(":").pop()] ?? 0) };
  },
  async deposit(item, count) {
    if (item === full) return 0;
    this.used.push([item, count]);
    return count;
  } });

test("the check places a stored station, asks for a missing one, or says "
  + "that none fits or could be set down; the villager claims it by itself",
async () => {
  const check = async (stock) => {
    sent.length = 0;
    const inventory = store(stock);
    const registry = new Villagers(() => ({}), inventory);
    registry.allUuids = async () => ["u1"];
    registry.readOne = async () => ({ profession: "shepherd",
      pos: { x: 0, y: 69, z: 0 }, home: { x: 0, y: 69, z: 0 } });
    const { wanted, problems } = await registry.check("Qwen", null);
    return { wanted, used: inventory.used, why: problems.map((each) =>
      each.match(/no dry spot|not be set down/)?.[0]).filter(Boolean),
    // and any command that claims it for the villager
    set: sent.filter((each) => /^setblock|^data modify/.test(each)) };
  };
  const took = ["minecraft:loom", -1];
  const set = ["setblock -1 69 0 minecraft:loom keep"];
  assert.deepEqual(await check({ loom: 1 }),
    { wanted: [], used: [took], why: [], set });
  assert.deepEqual(await check({}),
    { wanted: ["loom"], used: [took], why: [], set: [] });
  blocked = true;
  assert.deepEqual(await check({ loom: 1 }), { wanted: [],
    used: [took, ["minecraft:loom", 1]], why: ["not be set down"], set });
  blocked = false;
  solid = true;
  assert.deepEqual(await check({ loom: 1 }),
    { wanted: [], used: [], why: ["no dry spot"], set: [] });
  solid = false;
});

// Runs the rounds with id wanted; returns what they say and what they took
// from and put into the storehouse. With stop, a player says stop while
// the NPC works.
async function rounds(id, inventory, wanted = [id], stop = false) {
  const report = { working: 2, total: 3, problems: [], wanted };
  setGlobalContext({ dayTime: async () => 6000, inventory,
    villagers: { check: async () => report, list: () => [] },
    labels: { rebuild: async () => ({}) }, team: { humans: () => [] },
    skills: () => ({ get: () => null, upsert: async () => {} }) });
  const message = await activitiesMethods.villagerRounds.call({
    makeStation: activitiesMethods.makeStation,
    workshopFor: (station) => station,
    async workAt(at) {
      inventory.used.push(at);
      this.cancel = stop;
    } });
  return [message, inventory.used];
}

test("the rounds make a wanted station of stored materials, if any",
  async () => {
    const [made, used] = await rounds("composter", store({ oak_planks: 6 }));
    assert.match(made, /, made composter for those without one/);
    assert.deepEqual(used, ["refresh", "composter", ["oak_planks", -6],
      ["composter", 1], ["oak_slab", 5]]);
    const table = "fletching_table";
    const [short, unused] = await rounds(table, store({ oak_planks: 5 }));
    assert.match(short, /working\. Needs.*no materials for a fletching table/);
    assert.deepEqual(unused, ["refresh"]);
    const [other] = await rounds(table, store({ flint: 2, oak_planks: 4 }));
    assert.match(other, /, made fletching table for/);
  });

// another NPC can take materials while this one walks to the workbench
test("materials go back when some are gone or the station can't be stored",
  async () => {
    for (const left of [{ oak_planks: 1 }, {}]) {
      const raced = store({ flint: 2, ...left });
      raced.count = () => 9;
      const [gone, used] = await rounds("fletching_table", raced);
      assert.match(gone, /no materials for a fletching table/);
      assert.deepEqual(used.slice(2), [["flint", -2], ["oak_planks", -4],
        ["flint", 2], ...Object.entries(left)]);
    }
    const [full, back] = await rounds("composter",
      store({ oak_planks: 6 }, "composter"));
    assert.match(full, /no room for a composter/);
    assert.deepEqual(back.slice(2), [["oak_planks", -6], ["oak_planks", 6]]);
  });

test("after a stop nothing more is taken or made", async () => {
  const [said, used] = await rounds("composter",
    store({ oak_planks: 12, string: 2 }), ["composter", "loom"], true);
  assert.match(said, /no time for a composter/);
  assert.deepEqual(used, ["refresh", "composter"]);
});

test("each stored station's recipe is noted once for all; a failed save "
  + "costs no station",
  async () => {
    const saved = [], skills = {};
    let full = false;
    const make = (id, unstorable) => {
      setGlobalContext({ skills: () => ({ get: (name) => skills[name],
        async upsert(skill) {
          if (full) throw Error("full");
          saved.push(skill);
          skills[skill.name] = skill;
        } }), inventory: store({ oak_planks: 6, string: 2,
          paper: 2 }, unstorable) });
      return activitiesMethods.makeStation.call({ name: "Qwen",
        workshopFor: () => {}, workAt: async () => {} }, id);
    };
    assert.equal(await make("loom", "loom"), "no room");
    assert.deepEqual(saved, []);
    for (const id of ["loom", "composter", "loom"]) await make(id);
    const name = "recipes for workstations", by = "Qwen";
    const loom = "loom: 2 string + 2 oak planks.";
    assert.deepEqual(saved, [{ name, by, note: loom },
      { name, by, note: `${loom} composter: 7 oak slab.` }]);
    full = true;
    assert.equal(await make("cartography_table"), null);
  });
