// How an NPC gets to an empty cart.
const test = require("node:test"), assert = require("node:assert/strict");
const { setGlobalContext } = require("../lib/context");
const { activitiesMethods } = require("../lib/npc/activities");

// Returns how an NPC goes to a cart at height y, with the street beside
// it at height 70 or, when cell is null, no street.
async function way(y, cell = { x: 9, z: 5 }) {
  const went = [];
  setGlobalContext({ routes: { nearestWalkable: () => cell, idx: () => 0,
    grid: { y: [70] } } });
  await activitiesMethods.goToCart.call({
    walkRoute: async (to, options) => went.push(["walk", to, options]),
    standOn: async (to) => went.push(["hop", to]) },
  { x: 8.4, y, z: -5.6 });
  return went;
}

test("an NPC walks to a cart at the street's height", async () => {
  for (const y of [68, 70, 72]) {
    assert.deepEqual(await way(y), [["walk", { x: 9.5, y: 70, z: 5.5 },
      { noPaths: true }]]);
  }
});

test("it hops to one above or below, or with no street near", async () => {
  assert.deepEqual(await way(72.1), [["hop", { x: 8, y: 72, z: -6 }]]);
  assert.deepEqual(await way(67.9), [["hop", { x: 8, y: 67, z: -6 }]]);
  assert.deepEqual(await way(70, null), [["hop", { x: 8, y: 70, z: -6 }]]);
});
