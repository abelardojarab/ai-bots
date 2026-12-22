// Which place and room a request names (movementMethods.resolveArea).
const test = require("node:test");
const assert = require("node:assert/strict");
const { TownContext, setGlobalContext } = require("../lib/context");
const { movementMethods } = require("../lib/npc/movement");

const areas = {
  "st. mary": { areas: { entrance: {}, hall: {} } },
  mine: { aliases: ["mines"], areas: { entrance: {}, hall: {} } },
  park: { aliases: ["wolf ridge", "dock"], areas: { entrance: {}, hall: {} } },
  quay: { aliases: ["dock"], areas: { entrance: {}, hall: {} } },
  firm: { aliases: ["wolf ridge firm"],
    areas: { entrance: {}, hall: { aliases: ["lobby"] } } },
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

test("the longest name said wins, the first in the file on a tie", () => {
  assert.equal(resolve("the wolf ridge firm hall"), "firm");
  assert.equal(resolve("the dock hall"), "park");
});
