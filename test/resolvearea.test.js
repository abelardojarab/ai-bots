// Which place and room a request names (movementMethods.resolveArea).
const test = require("node:test");
const assert = require("node:assert/strict");
const { TownContext, setGlobalContext } = require("../lib/context");
const { movementMethods } = require("../lib/npc/movement");

const areas = {
  lane: { areas: { hall: {} } },
  "st. mary": { areas: { entrance: {}, hall: {} } },
  mine: { aliases: ["mines"], areas: { entrance: {}, hall: {} } },
  park: { aliases: ["wolf ridge", "dock"], areas: { entrance: {}, hall: {} } },
  quay: { aliases: ["dock"], areas: { entrance: {}, hall: {} } },
  firm: { aliases: ["wolf ridge firm"],
    areas: { entrance: {}, hall: { aliases: ["lobby"] } } },
  tower: require("../config/areas.json")["science tower"],
};
setGlobalContext(new TownContext({ areas: () => areas }));
const resolve = (query) => movementMethods.resolveArea(query)?.loc ?? null;

const room = (query) => movementMethods.resolveArea(query)?.areaKey;

test("a name, alias or room is said literally, as whole words with an s "
  + "allowed; the entrance is not a room", () => {
  assert.equal(resolve("st. mary hall"), "st. mary");
  assert.equal(resolve("st. marys hall"), "st. mary");
  assert.equal(resolve("st. maryss hall"), null);
  assert.equal(resolve("the mineshaft hall"), null);
  assert.equal(resolve("the coalmine hall"), null);
  assert.equal(resolve("st- mary hall"), null);
  assert.equal(room("the mine halls"), "hall");
  assert.equal(room("the mine hallway"), undefined);
  assert.equal(room("the firm lobby"), "hall");
  assert.equal(room("the firm lobbying"), undefined);
  assert.equal(room("the mine hall entrances"), "hall");
});

test("entrance or outside, as a word, is the way in if there is one and no "
  + "floor matches", () => {
  assert.equal(room("the planetarium floor 5 entrance"), "floor 5");
  assert.equal(room("top floor of the mine hall entrance"), "entrance");
  assert.equal(room("outside the mine hall"), "entrance");
  assert.equal(room("the mine hall reentrance outsider"), "hall");
  assert.equal(room("the lane hall entrance"), "hall");
});

test("the longest name said wins, the first in the file on a tie", () => {
  assert.equal(resolve("the wolf ridge firm hall"), "firm");
  assert.equal(resolve("the dock hall"), "park");
});

test("the name that named the place is not also its room's key", () =>
  assert.equal(resolve("take me to the planetarium"), null));
test("a floor or another name of the room still reaches it", () => {
  assert.equal(room("the planetarium floor 5"), "floor 5");
  assert.equal(room("the planetarium dome"), "planetarium");
});
