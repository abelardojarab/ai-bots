// setWalkingRules() with the real path rules and a world of one block.
const test = require("node:test");
const assert = require("node:assert/strict");
require.cache[require.resolve("../lib/core")] = { loaded: true,
  exports: { readJSON: (file, fallback) => fallback } };
const registry = require("prismarine-registry")("1.21.4");
const { setWalkingRules } = require("../lib/npc/movement");

test("NPCs walk through doors, not iron ones, dig and stack nothing, and a "
  + "fight keeps these rules", () => {
  let rules;
  const block = {};
  const bot = { registry, pvp: { movements: "its own" },
    blockAt: () => ({ ...block, shapes: [], boundingBox: "block" }),
    pathfinder: { setMovements: (moves) => { rules = moves; } } };
  setWalkingRules(bot);
  const open = (name) => {
    block.type = registry.blocksByName[name].id;
    const { safe, physical } = rules.getBlock({ x: 0, y: 0, z: 0 }, 0, 0, 0);
    return safe && !physical;
  };
  assert.equal(open("oak_door"), true);
  assert.equal(open("iron_door"), false);
  assert.equal(rules.canDig, false);
  assert.equal(rules.allow1by1towers, false);
  assert.ok(bot.pvp.movements === rules);
});

test("a bot without the fighting plugin gets the rules too", () => {
  let rules;
  setWalkingRules({ registry,
    pathfinder: { setMovements: (moves) => { rules = moves; } } });
  assert.equal(rules.canDig, false);
});
