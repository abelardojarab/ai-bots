// The NPCs' hops with a stub of lib/core.js that records server commands.
const test = require("node:test");
const assert = require("node:assert/strict");
const sent = [];
let answer = () => "";
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, fallback) => fallback,
  sleep: async () => {},
  rcon: async (command) => { sent.push(command);
    return answer(command); } } };
const { TownContext, setGlobalContext } = require("../lib/context");
const { movementMethods } = require("../lib/npc/movement");

test("an NPC hops onto dry ground within 8 blocks of the spot, over water "
  + "within 40", async () => {
  const hop = async (reply) => {
    sent.length = 0;
    answer = reply;
    await movementMethods.hopToGround.call({ name: "Qwen" }, -110, 40);
    answer = () => "";
    return [...sent];
  };
  const near = "spreadplayers -110 40 0 8 false Qwen";
  assert.deepEqual(await hop(() => "Spread 1 entity"), [near]);
  assert.deepEqual(await hop(() => "Could not spread 1 entity"),
    [near, near.replace(" 8 ", " 40 ")]);
});

test("a step the NPC cannot walk is a hop, unless it was cancelled",
  async () => {
    const step = async (npc) => {
      sent.length = 0;
      await movementMethods.stepTo.call({ name: "Qwen", ...npc },
        { x: 1, y: 2, z: 3 });
      return [...sent];
    };
    const blocked = async () => { throw new Error("blocked"); };
    assert.deepEqual(await step({ tryGoto: async () => true }), []);
    assert.deepEqual(await step({ tryGoto: async () => false }),
      ["tp Qwen 1 2 3"]);
    assert.deepEqual(await step({ tryGoto: blocked }), ["tp Qwen 1 2 3"]);
    assert.deepEqual(await step({ tryGoto() {
      this.cancel = true;
      return blocked();
    } }), []);
  });

test("the line's chunks are loaded for the ride; one that cannot be let go "
  + "does not keep the train taken", async () => {
  const { mineLine } = require("../config/behaviors.json");
  const [, company, mine] = mineLine.stations;
  const carts = { ride: async () => { sent.push("ride"); return true; },
    putAway: async () => {},
    clearTrack: async (boxes, station) =>
      sent.push(`clear ${boxes.length} ${station.name}`) };
  setGlobalContext(new TownContext({ behaviors: { mineLine }, carts }));
  sent.length = 0;
  answer = (command) => {
    if (/remove -150 18/.test(command)) throw new Error("timed out");
    return "";
  };
  assert.equal(await movementMethods.rideMineLine.call(
    { ...movementMethods, name: "Qwen", stepTo: async () => {} },
    { board: company, stops: [mine] }), true);
  answer = () => "";
  const boxes = ["-150 18 -73 18", "-150 19 -150 60", "-260 60 -151 60"];
  assert.deepEqual(sent, [...boxes.map((box) => `forceload add ${box}`),
    "clear 3 city mine station", "ride",
    ...boxes.map((box) => `forceload remove ${box}`)]);
  assert.equal(carts.mineRider, null);
});
