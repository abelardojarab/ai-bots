// A player asks an NPC to craft something. A stub takes lib/core.js's place
// (it needs the live secrets).
const test = require("node:test");
const assert = require("node:assert/strict");
const sent = [];
require.cache[require.resolve("../lib/core")] = { exports: { log: () => {},
  sleep: async () => {}, readJSON: (_, fallback) => fallback,
  rcon: async (command) => sent.push(command) } };
const { setGlobalContext } = require("../lib/context");
const { activitiesMethods } = require("../lib/npc/activities");

// Has Qwen craft item from stock ({ item: count }). left is what others
// leave of some of it on the way, room is how many items the chests take,
// and text and confirmed are the request's. Returns the last thing said,
// the job's result, what went out of (-) and into the chests, and the
// commands sent.
async function craft(item, stock, options = {}) {
  const { left = {}, text = item, confirmed } = options;
  let { room = 64 } = options;
  sent.length = 0;
  const said = [], moved = [];
  const put = (id, count) => {
    const fits = Math.min(count, room);
    room -= fits;
    if (fits || !count) moved.push([id, fits]);
    return fits;
  };
  setGlobalContext({ behaviors: { workshop: {} }, inventory: {
    refresh: async () => {}, count: (id) => stock[id] ?? 0,
    withdraw: async (id, count) => {
      const taken = Math.min(count, left[id] ?? stock[id] ?? 0);
      if (taken) moved.push([id, -taken]);
      return { taken };
    },
    deposit: async (id, count) => put(id, count),
    depositSpec: async (spec) => (put(spec, 1) ? {} : null) } });
  const result = await activitiesMethods.craft.call({ name: "Qwen",
    workAt: async () => {}, workshopFor: () => ({}),
    say: async (line) => said.push(line),
    bot: { registry: { itemsByName: { [item]: {} } } } },
  { text, confirmed, player: "Steve" });
  assert.ok(said.length > 0);
  return { said: said.at(-1), result, moved, sent: [...sent] };
}
const torch = { coal: 1, stick: 1 }, burnt = [["coal", -1], ["stick", -1]];
const sword = { iron_ingot: 5, stick: 5, lapis_lazuli: 5 };
const forged = [["iron_ingot", -2], ["stick", -1]];

test("what is crafted is stored, and kept by the NPC when it doesn't fit",
  async () => {
    assert.deepEqual(await craft("torch", torch), { sent: [],
      said: "Your torch is ready - I put it in the storehouse (Misc chest).",
      result: "torch stored in the Misc chest",
      moved: [...burnt, ["torch", 4]] });
    const some = await craft("torch", torch, { room: 1 });
    assert.match(some.said, /holding on to what the Misc chest didn't take/);
    assert.match(some.result, /^torch made, but not all fits the Misc chest/);
    assert.deepEqual(some.sent, ["give Qwen minecraft:torch 3"]);
    const { moved } = await craft("iron_sword", sword);
    assert.deepEqual(moved, [...forged, ["minecraft:iron_sword", 1]]);
  });

test("a batch with a name is stored and kept under it", async () => {
  const named = 'minecraft:torch[custom_name="Sun"]';
  const { moved, sent: given } = await craft("torch", torch,
    { room: 2, text: "torch named Sun" });
  assert.deepEqual(moved, [...burnt, [named, 1], [named, 1]]);
  assert.deepEqual(given, [`give Qwen ${named} 2`]);
});

test("nothing is made and all goes back when a material is short", async () => {
  const some = await craft("iron_sword", sword, { left: { iron_ingot: 1 } });
  assert.equal(some.said, "I couldn't get everything for the iron sword.");
  assert.deepEqual(some.result, { refused: some.said });
  assert.deepEqual(some.moved, [["iron_ingot", -1], ["iron_ingot", 1]]);
  const none = await craft("iron_sword", sword, { left: { stick: 0 } });
  assert.deepEqual(none.moved, [["iron_ingot", -2], ["iron_ingot", 2]]);
});

test("a stored workstation that another took first is not made", async () => {
  const { result } = await craft("loom", { loom: 1 }, { left: { loom: 0 } });
  assert.deepEqual(result, { refused: "Someone just took the last one!" });
});

test("enchanting takes lapis, only for what can be enchanted", async () => {
  const { moved } = await craft("iron_sword", sword,
    { room: 0, text: "enchanted iron_sword" });
  assert.deepEqual(moved, [...forged, ["lapis_lazuli", -3]]);
  assert.match((await craft("torch", torch, { text: "best torch" })).said,
    /^Your torch is ready/);
});

test("a missing material the player agreed to is made up", async () => {
  const { said } = await craft("torch", { coal: 1 }, { confirmed: true });
  assert.match(said, /^Your torch is ready/);
});

test("a stored workstation is fetched, and only that", async () => {
  const materials = { string: 2, oak_planks: 2 };
  const spent = [["string", -2], ["oak_planks", -2]];
  assert.deepEqual((await craft("loom", { loom: 1, ...materials })).moved,
    [["loom", -1], ["minecraft:loom", 1]]);
  assert.deepEqual((await craft("loom", materials)).moved,
    [...spent, ["minecraft:loom", 1]]);
  assert.deepEqual((await craft("torch", { torch: 4, ...torch })).moved,
    [...burnt, ["torch", 4]]);
});
