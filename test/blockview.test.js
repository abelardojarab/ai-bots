// blockIs() with a view of one block and a stub of lib/core.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const asked = [];
let reply;
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  rcon: async (command) => { asked.push(command); return reply; } } };
const { TownContext, setGlobalContext } = require("../lib/context");
const { blockIs } = require("../lib/blockview");

// Asks in a town where the bots see the block with the states.
const seen = (name, states, what) => {
  setGlobalContext(new TownContext({ team: { blockAt: () =>
    ({ name, getProperties: () => states }) } }));
  return blockIs(1, 2, 3, what);
};

test("the bots' view answers for names, states and tags", async () => {
  const lectern = { has_book: true, facing: "south" };
  for (const [name, states, what, answer] of [
    ["wheat", {}, "wheat", true], ["wheat", {}, "carrots", false],
    ["wheat", { age: 7 }, "wheat[age=7]", true],
    ["wheat", { age: 6 }, "wheat[age=7]", false],
    ["lectern", lectern, "lectern[has_book=true,facing=south]", true],
    ["lectern", lectern, "lectern[has_book=true,facing=west]", false],
    ["cave_air", {}, "#air", true], ["void_air", {}, "#air", true],
    ["light", {}, "#air", false],
    ["oak_door", { open: false }, "#wooden_doors[open=false]", true],
    ["iron_door", {}, "#wooden_doors", false],
    ["waxed_copper_door", {}, "#wooden_doors", false],
  ]) {
    assert.equal(await seen(name, states, what), answer, `${name}, ${what}`);
  }
  assert.deepEqual(asked, []);
});

test("a tag that the bots' view does not know is rejected", async () => {
  asked.length = 0;
  await assert.rejects(blockIs(1, 2, 3, "#fences"), /no tag #fences/);
  assert.deepEqual(asked, []);
});

test("the server answers for a place that no bot has loaded", async () => {
  setGlobalContext(new TownContext({ team: { blockAt: () => null } }));
  for (const [text, answer] of [["Test passed", true],
    ["Test failed", false], [null, null], ["not loaded", null]]) {
    reply = text;
    assert.equal(await blockIs(1, 2, 3, "#air"), answer);
    assert.equal(asked.pop(), "execute if block 1 2 3 #minecraft:air");
  }
  await blockIs(1, 2, 3, "wheat[age=7]");
  assert.equal(asked.pop(), "execute if block 1 2 3 minecraft:wheat[age=7]");
});
