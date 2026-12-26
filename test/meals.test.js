// The NPCs' three meals a day, and how they refill the storehouse.
const test = require("node:test"), assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none, writeJSON() {},
  sleep: async () => {},
  rcon: async () => "" } };
const { TownContext, setGlobalContext, getContext } = require("../lib/context");
const { methods } = require("../lib/npc");
const { mealAt } = require("../lib/npc/meals");
const { Scheduler } = require("../lib/scheduler");

// Returns an NPC at 0 69 0 with a storehouse; the work it logs is in work.
function town(stock = {}) {
  const did = [], work = [], state = { houses: {} };
  const inventory = { refresh: async () => {},
    count: (item) => stock[item] ?? 0,
    withdraw: async (item, count) => {
      const taken = Math.min(count, stock[item] ?? 0);
      stock[item] = (stock[item] ?? 0) - taken;
      return { taken };
    },
    deposit: async (id, count) => {
      const item = id.replace("minecraft:", "");
      stock[item] = (stock[item] ?? 0) + count;
      return count;
    } };
  setGlobalContext(new TownContext({ inventory, state,
    team: { addWork: (entry) => work.push(entry) }, behaviors: {
      restaurant: { hangoutSpots: [{ x: 40, y: 74, z: 0 }] } } }));
  const bot = { entity: { position: new Vec3(0, 69, 0) },
    inventory: { items: () => [] },
    consume: async () => did.push("eat") };
  const npc = { ...methods, name: "Qwen", bot, say: async () => {},
    walkRoute: async ({ x, z }) => did.push(`walk ${x} ${z}`),
    hold: async (item) => did.push(`hold ${item}`),
    workAt: async () => did.push("cook"), workshopFor: () => ({}) };
  return { npc, did, work, stock, state };
}

test("the meals of a day, and none between them or at night", () => {
  assert.equal(mealAt(null), undefined, "the time is unknown");
  const names = [0, 2999, 3000, 5500, 7999, 8000, 10500, 12499, 12500, 18000]
    .map((time) => mealAt(time)?.name);
  assert.deepEqual(names, ["breakfast", "breakfast", undefined, "lunch",
    "lunch", undefined, "dinner", "dinner", undefined, undefined]);
});

test("the scheduler calls each free NPC to each meal once", () => {
  const due = new Map(), calls = [];
  const team = { due: (key, minutes) => { assert.equal(minutes, 5);
    return !due.has(key); }, mark: (key) => due.set(key, true) };
  const npc = (name) => ({ name, enqueue: (task) => calls.push([name, task]) });
  const scheduler = new Scheduler({ team });
  const npcs = [npc("Qwen"), npc("Gemini")];
  scheduler.callToMeals(null, npcs);
  assert.deepEqual(calls, [], "the time is unknown");
  for (const time of [null, 4000, 100, 200]) scheduler.callToMeals(time, npcs);
  const breakfast = { type: "meal", text: "breakfast", agenda: true };
  assert.deepEqual(calls, [["Qwen", breakfast], ["Gemini", breakfast]]);
  scheduler.callToMeals(6000, npcs);
  assert.deepEqual(calls.slice(2).map(([, { text }]) => text),
    ["lunch", "lunch"]);
});

const FULL = { cod: 64, cooked_salmon: 64, cooked_cod: 64, bread: 64,
  milk_bucket: 64 };

test("breakfast is bread and milk where the NPC is", async () => {
  const { npc, did, work, stock } = town({ ...FULL });
  assert.equal(await npc.runTask({ type: "meal", text: "breakfast" }),
    "had bread for breakfast");
  assert.deepEqual(did, ["hold bread", "eat", "hold air", "hold milk_bucket",
    "eat", "hold air"]);
  assert.deepEqual([stock.bread, stock.milk_bucket, stock.bucket],
    [63, 63, 1]);
  assert.deepEqual([work, npc.busy], [[], null]);
});

test("an NPC at a meal is busy, until it ends or fails", async () => {
  const { npc } = town({ ...FULL });
  const seen = [];
  npc.bot.consume = async () => seen.push(npc.busy.label);
  npc.restock = async () => { throw new Error("no connection"); };
  await assert.rejects(npc.eatMeal("lunch"), /no connection/);
  assert.deepEqual([seen, npc.busy], [["having lunch"], null]);
});

test("an NPC called away on the way to its table eats nothing", async () => {
  const { npc, stock } = town({ ...FULL });
  npc.walkRoute = async () => { npc.cancel = true; };
  assert.equal(await npc.eatMeal("dinner"), "was called away from dinner");
  assert.deepEqual([stock, npc.busy], [FULL, null]);
});

test("without milk no bucket comes back", async () => {
  const { npc, stock } = town({ ...FULL, milk_bucket: 0 });
  npc.restock = async () => null;
  await npc.eatMeal("Breakfast, please");
  assert.deepEqual([stock.bread, stock.bucket], [63, undefined]);
});

test("an NPC asks which meal when it was not told", async () => {
  const { npc, stock } = town({ ...FULL });
  const asked = [], question = "Breakfast, lunch or dinner?";
  npc.say = async (text) => asked.push(text);
  await npc.eatMeal("supper");
  await npc.eatMeal();
  assert.deepEqual(asked, [question, question]);
  assert.deepEqual(stock, FULL);
});

test("dinner is at a table that is near, of what there is", async () => {
  const { npc, did } = town({ ...FULL, cooked_salmon: 0, cooked_beef: 1 });
  npc.restock = async () => null;
  assert.equal(await npc.eatMeal("dinner"), "had cooked beef for dinner");
  assert.deepEqual(did, ["walk 40.5 0.5", "hold cooked_beef", "eat",
    "hold air"]);
  const edge = town({ ...FULL });
  edge.npc.bot.entity.position = new Vec3(-20, 69, 0);
  await edge.npc.eatMeal("dinner");
  assert.ok(edge.did.includes("walk 40.5 0.5"), "60 blocks");
  const far = town({ ...FULL });
  far.npc.bot.entity.position = new Vec3(-21, 69, 0);
  await far.npc.eatMeal("dinner");
  assert.deepEqual(far.did, ["hold cooked_salmon", "eat", "hold air"]);
  delete getContext(far.npc).behaviors.restaurant;
  assert.equal(await far.npc.eatMeal("dinner"), "had cooked salmon for dinner");
});

test("food that cannot be eaten goes back, the next is tried", async () => {
  const { npc, stock, did } = town({ ...FULL, apple: 1 });
  let tries = 0;
  npc.bot.consume = async () => { if (!tries++) throw new Error("no"); };
  assert.equal(await npc.eatMeal("breakfast"), "had apple for breakfast");
  assert.deepEqual([stock.bread, stock.apple], [64, 0]);
  assert.deepEqual(did, ["hold bread", "hold air", "hold apple", "hold air",
    "hold milk_bucket", "hold air"]);
});

test("an empty storehouse gives no meal", async () => {
  const none = town({});
  none.npc.restock = async () => null;
  assert.equal(await none.npc.eatMeal("lunch"),
    "found nothing to eat for lunch");
});

test("a meal ends with one chore, each at most every 20 minutes", async () => {
  const { npc, work, state } = town({ ...FULL, milk_bucket: 0, cod: 0 });
  const chores = [];
  npc.milkCows = async () => { chores.push(npc.busy.label); return 2; };
  npc.goFishing = async () => { chores.push("fish"); return "Caught 3 cod."; };
  await npc.eatMeal("lunch");
  assert.deepEqual(work, [{ by: "Qwen", type: "food", status: "done",
    label: "had cooked cod for lunch; milk_bucket was short: got 2" }]);
  await npc.eatMeal("lunch");
  assert.equal(work.length, 2);
  assert.match(work[1].label, /cod was short: Caught 3 cod\.$/);
  await npc.eatMeal("lunch");
  const milk = "restocking the storehouse";
  assert.deepEqual(chores, [milk, "fish"]);
  state.restocking.milkCows -= 20 * 60000;
  await npc.eatMeal("lunch");
  assert.deepEqual(chores, [milk, "fish", milk]);
});

test("the paid NPC fills its pantry, not the storehouse", async () => {
  const { npc, work } = town({ ...FULL, milk_bucket: 0 });
  npc.cfg = { paid: true };
  npc.milkCows = () => assert.fail("no chore");
  for (const [chore, logged] of [[null, 0], ["shopped", 1]]) {
    npc.keepPantry = async () => chore;
    assert.equal(await npc.eatMeal("lunch"), "had cooked cod for lunch");
    assert.equal(work.length, logged);
  }
});

test("within an hour of the last fishing nobody fishes after a meal, but "
  + "does another chore", async () => {
  const minute = 60000;
  for (const [ago, wanted] of [[59, "cook"], [61, "fish"]]) {
    const { npc, state } = town({ ...FULL, cod: 0, cooked_cod: 0 });
    state.fishedAt = Date.now() - ago * minute;
    let chore;
    npc.goFishing = async () => { chore = "fish"; return "1 cod"; };
    npc.cookFish = async () => { chore = "cook"; return "none"; };
    await npc.eatMeal("lunch");
    assert.equal(chore, wanted, `${ago} minutes`);
  }
});

test("a player's request comes before the chore after a meal", async () => {
  const { npc } = town({ ...FULL, milk_bucket: 0 });
  npc.bot.consume = async () => { npc.cancel = true; };
  npc.milkCows = () => assert.fail("no chore");
  assert.equal(await npc.eatMeal("lunch"), "had cooked cod for lunch");
});

test("what is in store in full is not got", async () => {
  const { npc } = town({ milk_bucket: 6, bread: 16, cod: 16, cooked_cod: 16,
    cooked_salmon: 8 });
  assert.equal(await npc.restock(), null);
  assert.equal(npc.busy, undefined);
});

test("fish are cooked, or go back raw when interrupted", async () => {
  const { npc, stock, did } = town({ cod: 10, salmon: 2 });
  assert.equal(await npc.cookFish(), "cooked 10 fish");
  assert.deepEqual(stock, { cod: 2, salmon: 0, cooked_cod: 8,
    cooked_salmon: 2 });
  assert.deepEqual(did, ["cook", "cook"]);
  assert.equal(await npc.cookFish(), "cooked 2 fish");
  assert.equal(did.length, 3, "nothing to cook, no walk to the oven");
  const called = town({ cod: 3, salmon: 3 });
  called.npc.cancel = true;
  assert.equal(await called.npc.cookFish(), "no fish to cook");
  assert.deepEqual(called.stock, { cod: 3, salmon: 3 });
  called.npc.cancel = false;
  called.npc.workAt = async () => { throw new Error("no way"); };
  await assert.rejects(called.npc.cookFish(), /no way/);
  assert.deepEqual(called.stock, { cod: 3, salmon: 3 });
});
