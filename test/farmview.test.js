// The blocks a farm round (farmCare()) acts on, and who is asked for them.
const test = require("node:test");
const assert = require("node:assert/strict");
const registry = require("prismarine-registry")("26.1");
const Block = require("prismarine-block")(registry);
const core = require("../lib/core");
let commands, server;
const { rcon } = core;
// The server has the blocks in server, and its replies about LOST are lost:
// about the kind and the age of a crop, water, farmland and what is above.
const LOST = ["-58 69 23 minecraft:carrots", "-57 68 23 minecraft:water",
  "-56 68 23 minecraft:farmland", "-52 69 23 minecraft:air",
  "-51 69 23 minecraft:potatoes[age=7]"]
  .map((block) => `execute if block ${block}`);
core.rcon = async (command) => {
  commands.push(command);
  if (LOST.includes(command)) return null;
  return server.some((block) => command === `execute if block ${block}`)
    ? "Test passed" : "Test failed";
};
const { TownContext, getGlobalContext, setGlobalContext } =
  require("../lib/context");
const before = getGlobalContext();
test.after(() => { core.rcon = rcon; setGlobalContext(before); });
const { activitiesMethods } = require("../lib/npc/activities");

// Runs a farm round where the bots see what view returns for x, y and z,
// and returns its summary.
function round(view, loaded = []) {
  commands = [];
  server = loaded;
  const nothing = async () => {};
  setGlobalContext(new TownContext({ findPlace: () => null,
    inventory: { refresh: nothing }, team: { blockAt: view } }));
  return { ...activitiesMethods, name: "Mistral", walkRoute: nothing,
    settle: nothing, hold: nothing, say: nothing,
    bot: { swingArm: () => {} } }.farmCare(true);
}
const stateOf = (name, age = 0) =>
  Block.fromStateId(registry.blocksByName[name].minStateId + age, 0);
const asked = () => commands.filter((command) => /^execute if/.test(command));

test("a round tends crops, soil and water by the bots' view",
  async () => {
    // one row: wheat, carrots, potatoes and beetroots, the first of each
    // ripe, two empty places, one of them not tilled, and water elsewhere
    const crops = { "-60": ["wheat", 7], "-59": ["wheat", 6],
      "-58": ["carrots", 7], "-52": ["potatoes", 7], "-49": ["beetroots", 3],
      "-48": ["beetroots", 2], "-57": ["air"], "-56": ["air"] };
    const summary = await round((x, y, z) => z !== 23 || !crops[x]
      ? stateOf("water") : y === 69 ? stateOf(...crops[x])
        : stateOf(x === -56 ? "dirt" : "farmland"));
    assert.match(summary, /: 4 crops harvested, 2 fertilized /);
    assert.match(summary, / 2 seeds planted, and 1 plots re-tilled/);
    assert.deepEqual(asked(), []);
  });

test("the server is asked about a farm that no bot has loaded, and a lost "
  + "reply leaves the place alone", async () => {
  const summary = await round(() => null, ["-60 68 23 minecraft:farmland",
    "-60 69 23 minecraft:wheat", "-60 69 23 minecraft:wheat[age=7]",
    "-59 68 23 minecraft:farmland", "-59 69 23 minecraft:wheat",
    "-58 68 23 minecraft:farmland", "-52 68 23 minecraft:farmland",
    "-52 69 23 minecraft:potatoes", "-52 69 23 minecraft:potatoes[age=7]",
    "-51 68 23 minecraft:farmland", "-51 69 23 minecraft:potatoes"]);
  assert.match(summary, /: 1 crops harvested, 1 fertilized/);
  assert.ok(!commands.some((command) =>
    /^setblock -5[12678] 6. 23 /.test(command)));
  assert.ok(LOST.every((command) => asked().includes(command)));
});
