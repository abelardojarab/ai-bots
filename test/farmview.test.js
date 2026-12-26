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

// Tends a greenhouse of a row of five places, one of water and three
// melons, by view; npc overrides the NPC. Returns what tendGreenhouse() does.
const GLASS = { x1: 1, x2: 6, z1: 5, z2: 5, waterX: 6, cropY: 69,
  melons: { x1: 1, x2: 3, z: 9 } };
function tend(view, { loaded = [], glass = GLASS, ...npc } = {}) {
  commands = [];
  server = loaded;
  setGlobalContext(new TownContext({ team: { blockAt: view } }));
  return activitiesMethods.tendGreenhouse.call(
    { bot: { swingArm: () => {} }, ...npc }, glass);
}
const wheat = () => stateOf("wheat", 7);
const changes = () => commands.filter((command) => !/^execute/.test(command));

test("the greenhouse is tended by the bots' view", async (context) => {
  context.mock.method(Math, "random", () => 0.4);
  const row = [["wheat", 7], ["beetroots", 3], ["carrots", 6], ["air"],
    ["poppy"], ["wheat", 7]];
  const melons = ["melon", "air", "melon"];
  const view = (x, y, z) =>
    stateOf(...(z === 5 ? row[x - 1] : [melons[x - 1]]));
  assert.deepEqual(await tend(view),
    { harvested: 2, replanted: 1, melons: 2 });
  assert.deepEqual(commands, ["setblock 1 69 5 minecraft:wheat[age=0]",
    "setblock 2 69 5 minecraft:beetroots[age=0]",
    "setblock 4 68 5 minecraft:farmland[moisture=7]",
    "setblock 4 69 5 minecraft:wheat[age=0]",
    "setblock 1 69 9 minecraft:air", "setblock 2 69 9 minecraft:melon",
    "setblock 3 69 9 minecraft:air"]);
  context.mock.method(Math, "random", () => 0.2);
  await tend((x) => stateOf(...(x === 3 ? ["carrots", 6] : ["poppy"])));
  assert.ok(commands.includes("setblock 3 69 5 minecraft:carrots[age=7]"));
  context.mock.method(Math, "random", () => 0.6);
  await tend(() => stateOf("melon"));
  assert.deepEqual(commands, [], "ripe melons may stay for the looks");
  await tend(wheat, { glass: { ...GLASS, melons: undefined } });
  assert.equal(commands.length, 5, "a greenhouse without melons");
});

test("an NPC that is called away leaves the greenhouse", async () => {
  await tend(wheat, { cancel: true });
  assert.deepEqual(commands, [], "called away before the first place");
  const npc = { bot: { swingArm() { npc.cancel = true; } } };
  await activitiesMethods.tendGreenhouse.call(npc, { ...GLASS, x2: 1 });
  assert.deepEqual(commands, ["setblock 1 69 5 minecraft:wheat[age=0]"],
    "called away before the melons");
});

test("a lost reply leaves a place in the greenhouse alone",
  async (context) => {
    context.mock.method(Math, "random", () => 0.2);
    const lost = ["1 69 5 minecraft:wheat[age=7]", "2 69 5 minecraft:air",
      "3 69 9 minecraft:melon"].map((block) => `execute if block ${block}`);
    LOST.push(...lost);
    await tend(() => null, { loaded: ["1 69 5 minecraft:wheat"] });
    assert.deepEqual(changes(), ["setblock 1 69 9 minecraft:melon",
      "setblock 2 69 9 minecraft:melon"]);
    LOST.splice(-lost.length);
  });

test("the kitchen round stocks what the greenhouse gave", async () => {
  const said = [], nothing = async () => {};
  commands = [];
  setGlobalContext(new TownContext({ behaviors: { restaurant: {
    greenhouse: {}, fishing: {}, copperChest: [1, 2, 3], door: {} } },
  team: { addWork() {} } }));
  await activitiesMethods.kitchenDuty.call({ walkRoute: nothing,
    settle: nothing, say: async (text) => said.push(text),
    fishAt: async () => ({ cod: 1, salmon: 0 }),
    tendGreenhouse: async () => ({ harvested: 9, replanted: 4, melons: 2 }) });
  assert.match(said.at(-1), /9 harvested, 4 replanted, 2 melons; /);
  for (const stock of ["container.0 with minecraft:bread 5",
    "container.3 with minecraft:melon_slice 18"]) {
    assert.ok(commands.includes(`item replace block 1 2 3 ${stock}`));
  }
});
