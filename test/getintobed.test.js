// Why the server lets no NPC into a bed. A stub takes lib/core.js's place
// (it needs the live secrets).
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const limits = [];
require.cache[require.resolve("../lib/core")] = { exports: {
  readJSON: (_, fallback) => fallback,
  withTimeout: (promise, ms) => { limits.push(ms); return promise; } } };
const { getIntoBed } = require("../lib/npc/activities");

const failure = new Error("bot is not sleeping");
// Returns a bot that gets messages ([text, position]), fails unless asleep.
function sleeper(messages, asleep = false) {
  const bot = new EventEmitter();
  bot.sleep = async (bed) => {
    assert.equal(bed, "bed");
    for (const message of messages) bot.emit("message", ...message);
    if (!asleep) throw failure;
  };
  return bot;
}

test("a refusal gets the last reason, a cause, and drops the listener",
  async () => {
    const bot = sleeper([["Too far", "game_info"],
      ["You may not rest now", "game_info"], [" ", "game_info"],
      ["hello", "chat"]]);
    await assert.rejects(getIntoBed(bot, "bed"), {
      message: "bot is not sleeping (You may not rest now)",
      cause: failure });
    assert.equal(bot.listenerCount("message"), 0);
  });

test("without a reason the error stays as it is", async () => {
  await assert.rejects(getIntoBed(sleeper([]), "bed"),
    (error) => error === failure);
});

test("getting into bed has 10 seconds and leaves nothing listening",
  async () => {
    limits.length = 0;
    const bot = sleeper([], true);
    await getIntoBed(bot, "bed");
    assert.deepEqual(limits, [10000]);
    assert.equal(bot.listenerCount("message"), 0);
  });
