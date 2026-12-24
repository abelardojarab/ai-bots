// After a train ride in town the cart goes back into a station's chest.
const test = require("node:test"), assert = require("node:assert/strict");
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log() {}, readJSON: (file, none) => none, updateJSON() {} } };
const travel = require("../lib/travel");
const { setGlobalContext } = require("../lib/context");
const { walkRoute } = require("../lib/npc/movement").movementMethods;
const at = (x) => ({ x, y: 74, z: 0, clone: () => at(x) });
const west = { name: "west", stop: [[0, 74, 0]] }, east = { name: "east" };
travel.plan = () => ({ mode: "train", board: west, alight: east,
  stops: [east], rideSecs: 1, secs: 9, trackBlocks: 200 });
const fail = async () => { throw new Error("no rail"); };
// where the NPC is after the ride (null: gone), and how the ride ends
for (const [spot, ride, ...expected] of [[0, async () => true, "Qwen east"],
  [150, async () => false, "Qwen east"], [20, async () => false, "Qwen west"],
  [null, fail, "Qwen west", "no rail"]]) {
  test(`${expected} after a ride to ${spot}`, async () => {
    const put = [], npc = { name: "Qwen", bot: { entity: { position: at(0) } },
      async walkRouteInner() {} };
    setGlobalContext({ behaviors: {}, carts: { stations: () => [west, east],
      nearestStation: ({ x }) => (x > 100 ? east : west), ride() {
        npc.bot.entity = spot === null ? null : { position: at(spot) };
        return ride();
      }, putAway: async (name, to) => put.push(`${name} ${to.name}`) } });
    await walkRoute.call(npc, at(210))
      .catch(({ message }) => put.push(message));
    assert.deepEqual(put, expected);
  });
}
