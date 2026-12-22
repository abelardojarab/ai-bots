// lib/core.js is a stub: a chest of 3 lecterns, and answer to each change.
const test = require("node:test"), assert = require("node:assert/strict");
let answer = "Replaced a slot at 1, 2, 3 with [Lectern]";
require.cache[require.resolve("../lib/core")] = { exports: {
  readJSON: () => ({ categories: { Misc: { chests: [[1, 2, 3]] } } }),
  rcon: async (command) => (/^item/.test(command) ? answer
    : '[{Slot: 0b, id: "minecraft:lectern", count: 3}]') } };
const { Inventory } = require("../lib/inventory");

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
