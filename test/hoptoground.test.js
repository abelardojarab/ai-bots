// hopToGround() with a stub of lib/core.js that records server commands.
const test = require("node:test");
const assert = require("node:assert/strict");
const sent = [];
let answer = () => "";
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, fallback) => fallback,
  sleep: async () => {},
  rcon: async (command) => { sent.push(command);
    return answer(command); } } };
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
