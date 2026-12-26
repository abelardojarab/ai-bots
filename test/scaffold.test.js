// climbScaffold() with a stub of lib/core.js: ground at y 60, air above.
const test = require("node:test");
const assert = require("node:assert/strict");
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log() {}, readJSON: (file, fallback) => fallback,
  sleep: async () => {}, rcon: async () => "" } };
const { TownContext, setGlobalContext } = require("../lib/context");
const { movementMethods } = require("../lib/npc/movement");

test("an NPC that climbs a scaffold keeps its gravity", async () => {
  setGlobalContext(new TownContext({ blocksDoorway: () => false,
    team: { blockAt: (x, y) => (y > 60 ? { name: "air" }
      : { name: "stone", boundingBox: "block" }) } }));
  const gravity = 0.08, physics = { gravity };
  // as in mineflayer: stopFlying() puts back what startFlying() saved
  const creative = { stopFlying: () => { physics.gravity = null; } };
  const npc = { ...movementMethods, name: "Qwen", hold: async () => {},
    bot: { physics, creative, swingArm() {} } };
  assert.equal(await npc.climbScaffold(5, 5, 64), true);
  assert.equal(npc.scaffold.top, 63);
  assert.equal(physics.gravity, gravity);
});
