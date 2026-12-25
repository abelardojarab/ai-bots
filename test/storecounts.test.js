// lib/core.js is a stub: a chest of 3 lecterns, and answer to each change.
const test = require("node:test"), assert = require("node:assert/strict");
const sent = [];
let answer = "Replaced a slot at 1, 2, 3 with [Lectern]";
require.cache[require.resolve("../lib/core")] = { exports: {
  readJSON: () => ({ categories: { Misc: { chests: [[1, 2, 3]] } } }),
  rcon: async (command) => (/^item/.test(command) && sent.push(command) ? answer
    : '[{Slot: 0b, id: "minecraft:lectern", count: 3}]') } };
const { Inventory } = require("../lib/inventory");

test("no stack is bigger than the server allows", async () => {
  for (const item of ["egg", "blue_egg", "brown_egg", "snowball", "bone",
    "ender_pearl", "honey_bottle", "armor_stand", "oak_sign", "red_banner",
    "turtle_egg"]) {
    await Inventory.prototype.deposit(item, 20);
    const stacks = sent.splice(0).map((command) => command.split(" ").pop());
    assert.equal(stacks.join(), /bone|turtle/.test(item) ? "20" : "16,4", item);
  }
});

test("only what the server says it did counts as stored or taken", async () => {
  const { deposit, withdraw, depositSpec } = Inventory.prototype;
  const chests = { allChests: () => [{ pos: [1, 2, 3] }] };
  const counts = async () => [await deposit("lectern", 2),
    (await withdraw.call(chests, "lectern", 2)).taken,
    !!(await depositSpec("minecraft:loom"))];
  assert.deepEqual(await counts(), [2, 2, true]);
  for (answer of [null, "That position is not loaded"]) {
    assert.deepEqual(await counts(), [0, 0, false], answer);
  }
});
