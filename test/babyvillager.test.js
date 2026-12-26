// Which NPC tick() sends to a baby villager in town.
const test = require("node:test"), assert = require("node:assert/strict");
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none, writeJSON() {},
  sleep: async () => {}, rcon: async () => "" } };
const { Scheduler } = require("../lib/scheduler");

// Returns the scheduler of a town with the NPCs, a grown villager, a baby
// and nothing due.
function town(...npcs) {
  const villagers = [{ name: "Bob", uuid: "b" },
    { isBaby: true, name: "Kid", uuid: "u" }];
  const team = { online: () => npcs, humans: () => [],
    due: () => false, mark: () => {}, blockAt: () => null,
    get: () => null, addWork: () => {}, schedule: {},
    members: new Map() };
  const behaviors = { schedules: {}, friendships: [], roles: {} };
  const carts = { freeRiders: async () => {}, emptyCarts: async () => [] };
  const routes = { hasGrid: () => false };
  return new Scheduler({ team, behaviors, routes, villagers: {
    list: () => villagers, save: () => {} },
    nightWatch: { tick: async () => {} },
    welcome: { note: () => {}, next: () => null },
    carts, labels: { all: () => [] },
    dayTime: async () => null, state: {} });
}

// Returns a free, unpaid NPC, but for what more says. It adds each task it
// gets to sent, as [name, task].
const npc = (sent, name, more = {}) => ({ name, cfg: {}, bot: { entity: {} },
  resumeWork: () => {}, enqueue: (task) => sent.push([name, task]), ...more });
const unfit = (sent) => [npc(sent, "offline", { bot: null }),
  npc(sent, "loading", { bot: {} }), npc(sent, "busy", { running: true }),
  npc(sent, "paid", { cfg: { paid: true } })];

test("a baby villager gets the NPC that is free and unpaid", async () => {
  const sent = [];
  await town(...unfit(sent), npc(sent, "Qwen")).tick();
  assert.deepEqual(sent, [["Qwen",
    { type: "helpkid", villager: "Kid", uuid: "u", duty: true }]]);
});

test("nobody is sent while no NPC is both free and unpaid", async () => {
  const sent = [];
  await town(...unfit(sent)).tick();
  assert.deepEqual(sent, []);
});
