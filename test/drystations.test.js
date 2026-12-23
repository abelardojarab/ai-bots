// drystations on looms at z 0 with no villager loaded. A stub takes
// lib/core.js's place (it needs the live secrets).
const test = require("node:test");
const assert = require("node:assert/strict");
const sent = [];
require.cache[require.resolve("../lib/core")] = { exports: { log: () => {},
  sleep: async () => {}, readJSON: () => ({ villagers: {
    ann: { status: "gone", jobSite: { x: 1, y: 69, z: 0 } },
    bo: { status: "gone" }, cy: { status: "gone", replacedBy: "ann",
      jobSite: { x: 2, y: 69, z: 0 } } } }),
  rcon: async (command) => sent.push(command) && "No entity was found" } };
const { setGlobalContext } = require("../lib/context");
const { Villagers } = require("../lib/villagers");
const { EXTRA } = require("../lib/npc/actions");

test("the station of a villager that was not found stays, unless it was "
  + "replaced", async (context) => {
  context.mock.method(require("node:fs"), "writeFileSync",
    (_, lines) => sent.push(lines));
  setGlobalContext({ villagers: new Villagers(() => ({})), team: {
    blockAt: () => ({ name: "loom", getProperties: () => ({}) }) } });
  assert.equal(await EXTRA.drystations.call({ name: "Qwen" },
    { zones: [{ x1: 1, x2: 2, z1: 0, z2: 0 }], y1: 69, y2: 69 }),
  "stations: moved 0 home (-), removed 1 that nobody works at; "
    + "left: loom at 1 69 0 (its villager was not found)");
  assert.deepEqual(sent.filter((each) => /^setblock/.test(each)),
    ["setblock 2 69 0 minecraft:air", "setblock 2 69 0 minecraft:loom\n"]);
});
