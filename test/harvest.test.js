// The harvest a player asks for (harvestCrop()), on the game's own blocks.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const registry = require("prismarine-registry")("26.1");
const Block = require("prismarine-block")(registry);
const core = require("../lib/core");
const commands = [];
core.rcon = async (command) => { commands.push(command); return ""; };
core.sleep = async () => {};
require("../lib/storehouse").chestFor = () => [1, 2, 3];
const { TownContext, setGlobalContext } = require("../lib/context");
const { activitiesMethods } = require("../lib/npc/activities");

test("only the ripe crops are harvested", async () => {
  const { minStateId, maxStateId } = registry.blocksByName.wheat;
  // wheat's states run from age 0 to age 7
  const blocks = [maxStateId, maxStateId - 1, minStateId]
    .map((state) => Block.fromStateId(state, 0));
  const nothing = async () => {};
  setGlobalContext(new TownContext({ findPlace: () => null,
    inventory: { refresh: nothing } }));
  const bot = { registry, swingArm: () => {}, lookAt: nothing,
    blockAt: ({ x }) => blocks[x],
    findBlocks: ({ useExtraInfo }) => blocks.flatMap((block, x) =>
      useExtraInfo(block) ? [new Vec3(x, 69, 0)] : []) };
  const npc = { ...activitiesMethods, bot, settle: nothing, hold: nothing,
    goTo: nothing, say: nothing };
  assert.equal(await npc.harvestCrop("wheat"), "harvested 1 wheat");
  assert.deepEqual(commands.filter((command) => /^setblock/.test(command)),
    ["setblock 0 69 0 minecraft:wheat[age=0]"]);
});
