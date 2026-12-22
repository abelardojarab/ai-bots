// The main places an NPC lists; a stub takes lib/core.js's place.
const test = require("node:test");
const assert = require("node:assert/strict");
require.cache[require.resolve("../lib/core")] = { exports: {
  log: () => {}, readJSON: (_, fallback) => fallback, rcon: async () => "",
} };
const { dialogueMethods } = require("../lib/npc/dialogue");
const { setGlobalContext } = require("../lib/context");
// Returns the list of the places tower, Market and gone (it has no spot).
function listed(signposts) {
  setGlobalContext({ allPlaces: () => ({ tower: { x: 1, y: 2, z: 3 },
    Market: { x: 4, y: 5, z: 6 } }),
  behaviors: { mainPlaces: ["tower", "Market", "gone"], signposts } });
  return dialogueMethods.mainPlacesText();
}
const plain = "Main places in our city: tower (1 2 3), Market (4 5 6).";
test("a main place is listed with its signpost's other name", () =>
  assert.equal(listed({ names: { tower: "Planetarium" } }),
    plain.replace("tower", "tower, called Planetarium")));
test("a name that is the key in another case is not repeated", () =>
  assert.equal(listed({ names: { Market: "market", tower: "TOWER" } }),
    plain));
test("a place without a signpost name is listed by its key", () => {
  for (const none of [undefined, {}]) assert.equal(listed(none), plain);
});

// Returns the place list with the live config, every main place at 0 0 0.
function liveList() {
  const live = require("../config/behaviors.json");
  setGlobalContext({ behaviors: live, allPlaces: () => Object.fromEntries(
    live.mainPlaces.map((place) => [place, { x: 0, y: 0, z: 0 }])) });
  return dialogueMethods.mainPlacesText();
}
test("live config: a station is listed with its signpost name", () =>
  assert.ok(liveList().includes("north station, called Baker St Stn")));
test("live config: the library tower is listed as the Planetarium", () =>
  assert.ok(liveList().includes("science tower, called Planetarium")));
