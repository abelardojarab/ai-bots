// Tying a horse to a fence.
const test = require("node:test"), assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const sent = [];
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none, sleep: async () => {},
  rcon: async (command) => {
    sent.push(command);
    return / UUID$/.test(command)
      ? "Qwen has the following entity data: [I; -1, 0, 0, 1]" : "";
  } } };
const { TownContext, setGlobalContext } = require("../lib/context");
const { methods } = require("../lib/npc");
const { animalAsked } = require("../lib/npc/outings");

// Returns an NPC in a town with the horse Star, and what it did: did.
function rider() {
  sent.length = 0;
  const horse = { uuid: "u", type: "horse", name: "Star" }, did = [];
  const animals = { reg: { at: new Date().toISOString() },
    list: () => [horse], find: () => horse, update() {},
    nearestPlace: () => null, readOne: async () =>
      ({ pos: { x: 1, y: 69, z: 0 }, tame: true }) };
  setGlobalContext(new TownContext({ animals, team: { snapshot: {
    players: {} } }, behaviors: { stable: { x: 0, y: 0, z: 0 } } }));
  const npc = { ...methods, name: "Qwen", bot: { lookAt: async () => {},
    entity: { position: new Vec3(0, 69, 0) } }, hold: async () => {},
    walkRoute: async () => did.push("walk"), goTo: async () => {},
    say: async (text) => did.push(text) };
  return { npc, did };
}

// The nearest block may be a gate, which holds no lead.
test("a horse is tied to the nearest fence, if there is one", async () => {
  const { npc } = rider();
  let asked;
  npc.bot.registry = { blocksByName: {
    oak_fence: { name: "oak_fence", id: 1 },
    oak_fence_gate: { name: "oak_fence_gate", id: 2 } } };
  npc.bot.findBlock = (options) => {
    asked = options;
    return { position: new Vec3(1, 2, 3) };
  };
  assert.equal(await npc.tieToFence("u"), true);
  assert.deepEqual(asked, { matching: [1], maxDistance: 6 });
  assert.deepEqual(sent, ["data merge entity u {leash:[I;1,2,3]}"]);
  npc.bot.findBlock = () => null;
  assert.equal(await npc.tieToFence("u"), false);
  assert.equal(sent.length, 1);
});

// The fence is looked for around the NPC, so it goes to the horse first.
test("a horse is tied when asked, if a fence is near", async () => {
  const { npc, did } = rider();
  npc.tieToFence = async (uuid) => { did.push(`tie ${uuid}`); return true; };
  await npc.animalAction({ message: "tie Star to the fence" });
  npc.tieToFence = async () => false;
  await npc.animalAction({ message: "hitch the horse" });
  assert.deepEqual(did, ["walk", "tie u",
    "Star The Horse is tied to the fence.", "walk",
    "There is no fence near Star the horse to tie it to."]);
});

test("a player's words for what to do with an animal", () => {
  for (const verb of ["tie", "hitch", "pet", "leash", "catch", "tame",
    "lasso", "cuddle"]) assert.ok(animalAsked(`${verb} the horse`), verb);
  assert.ok(!animalAsked("there is a horse"));
  assert.ok(!animalAsked("a tier of the untied"));
});

test("the lead of a horse is held in the way the server saves it", async () => {
  await rider().npc.animalAction({ message: "lead Star to the stable" });
  assert.match(sent.join(), /merge entity u {leash:{UUID:\[I; -1, 0, 0, 1]}}/);
});
