// A job that cannot be done returns its excuse as { refused }.
const test = require("node:test");
const assert = require("node:assert/strict");
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none, sleep: async () => {},
  rcon: async () => "", locate: async () => ({ x: 0, y: 69, z: 0 }) } };
const { TownContext, setGlobalContext } = require("../lib/context");
const { methods } = require("../lib/npc");
const { EXTRA } = require("../lib/npc/actions");
const { WAITING } = require("../lib/approval");

// Has Qwen do a job of the type in a town with one animal and nothing else.
// Checks that it says the excuse it returns, or that it waits for an answer
// when waits is set, and returns what it said. town replaces parts of the
// town.
async function result(type, task, town = {}, waits = false) {
  const animal = { uuid: "u", type: "horse" };
  setGlobalContext(new TownContext({ behaviors: {}, findPlace: () => null,
    team: { snapshot: { players: {} }, get: () => null },
    works: { nearestPathCell: () => null },
    inventory: { refresh: async () => {}, count: () => 0 },
    villagers: { list: () => [] },
    animals: { reg: { at: new Date().toISOString() }, list: () => [animal],
      find: () => animal, summary: () => "", update() {},
      readOne: async () => ({ pos: {} }), ...town.animals }, ...town.parts }));
  const said = [];
  const npc = { ...methods, name: "Qwen", say: async (text) => said.push(text),
    resolveArea: () => null, walkRoute: async () => {},
    tieToFence: async () => false, goTo: async () => {}, settle() {},
    bot: { registry: { itemsByName: {}, blocksByName: {} },
      lookAt: async () => {}, findBlocks: () => [],
      entity: { position: { x: 0, y: 69, z: 0 } } } };
  const done = await EXTRA[type].call(npc, task);
  assert.deepEqual(done, waits ? WAITING : { refused: said.at(-1) });
  return said.at(-1);
}

test("a job that cannot be done returns its excuse", async () => {
  const here = { x: 0, y: 69, z: 0 };
  const places = { findPlace: () => ["farm", here],
    works: { newPath: async () => ({ ok: false, why: "a lake" }) } };
  const lost = { readOne: async () => null };
  const cow = { find: () => ({ uuid: "u", type: "cow" }) };
  for (const [excuse, type, task, town] of [
    [/What item/, "craft", { text: "zzz" }],
    [/Which gate/, "gate", { text: "moon" }],
    [/No crops are ripe/, "harvest", {}],
    [/I don't know where x is/, "path", { message: "from x to y" }],
    [/can't find any path/, "path", { player: "Al", message: "a path" }],
    [/Sorry, a lake/, "path", { message: "from x to y" }, { parts: places }],
    [/can't find that animal/, "animal", {}, { animals: { find() {} } }],
    [/isn't around/, "animal", {}, { animals: lost }],
    [/no fence/, "animal", { text: "tie it" }],
    [/can't be tamed/, "animal", { text: "tame it" }, { animals: cow }],
    [/to train right now/, "mentor", {}]]) {
    assert.match(await result(type, task, town), excuse);
  }
});

test("a job that asks for a yes waits for it", async () => {
  const wolf = { animals: { find: () => ({ uuid: "u", type: "wolf" }) } };
  assert.match(await result("animal", { text: "feed it" }, {}, true),
    /We have no .* Should I summon some/);
  assert.match(await result("animal", { text: "tame it" }, wolf, true),
    /Taming a wolf .* Should I summon some/);
});
