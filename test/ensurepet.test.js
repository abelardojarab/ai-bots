// When an NPC gets a new pet, and when it only calls the one it has. A
// stub of lib/core.js (it needs the live secrets) keeps the commands.
const test = require("node:test"), assert = require("node:assert/strict");
let sent = [], near = "";
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, sleep: async () => {}, readJSON: (file, none) => none,
  writeJSON: () => {}, withTimeout: (promise) => promise,
  rcon: async (command) => {
    sent.push(command);
    if (/UUID$/.test(command)) return "Qwen has: [I; 1, 2, 3, 4]";
    return /^execute at Qwen if/.test(command) ? near : "";
  } } };
const { setGlobalContext } = require("../lib/context");
const { activitiesMethods } = require("../lib/npc/activities");

// Runs ensurePet() with what pets.keep() finds; returns the commands and
// the homes that keep() was called with.
async function ensure(found, { house = null, beside = "" } = {}) {
  sent = [];
  near = beside;
  const homes = [];
  let saves = 0;
  setGlobalContext({ state: { houses: { Qwen: house } },
    houseEntrance: ({ x }) => ({ x, y: 69, z: 0 }),
    saveState: () => { saves++; },
    pets: { keep: async (name, type, home) => {
      homes.push(home);
      return found;
    } } });
  await activitiesMethods.ensurePet.call({ name: "Qwen",
    cfg: { pet: { type: "wolf", name: "Biscuit" } }, bot: { entity: {} } });
  assert.equal(saves, homes.length, "when each was seen is kept");
  return { sent, homes };
}

test("a pet that is only out of sight is not made again", async () => {
  assert.deepEqual((await ensure("missing")).sent, []);
});

test("a pet far off is called, one beside its NPC is not", async () => {
  const calls = async (beside) => (await ensure("kept", { beside })).sent
    .filter((line) => !line.startsWith("execute at Qwen if"));
  assert.deepEqual(await calls("Test passed"), []);
  assert.deepEqual(await calls("Test failed"),
    ["tp @e[type=minecraft:wolf,tag=pet_qwen,limit=1] Qwen"]);
});

test("a lost pet is replaced by one, which joins the others", async () => {
  const { sent: lines, homes } = await ensure("lost", { house: { x: 7 } });
  assert.equal(lines.filter((line) => /summon/.test(line)).length, 1);
  assert.match(lines.at(-1), /Tags:\["pet_qwen","npc_pet"\]/);
  assert.deepEqual(homes, Array(2).fill({ x: 7, y: 69, z: 0 }));
  assert.deepEqual((await ensure("lost")).homes, [null, null]);
});
