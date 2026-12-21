const test = require("node:test");
const assert = require("node:assert/strict");
const { TownContext, setGlobalContext } = require("../lib/context");
const { movementMethods } = require("../lib/npc/movement");
const areas = require("../config/areas.json");

test("\"the mines\" leads to the Mining Company's mine, \"the mineshaft\" "
  + "does not", () => {
  setGlobalContext(new TownContext({ areas: () => areas }));
  const resolve = (query) => {
    const found = movementMethods.resolveArea(query);
    return found && [found.loc, found.areaKey];
  };
  assert.deepEqual(resolve("take me to the mines"),
    ["mining company", "mine"]);
  assert.equal(resolve("take me to the mineshaft"), null);
});

test("the Mining Company's full name is not the water park's \"wolf "
  + "ridge\"", () => {
  setGlobalContext(new TownContext({ areas: () => areas }));
  const resolve = (query) => {
    const found = movementMethods.resolveArea(query);
    return found && [found.loc, found.areaKey];
  };
  assert.deepEqual(resolve("the wolf ridge mining company mine"),
    ["mining company", "mine"]);
  assert.deepEqual(resolve("take me to the wolf ridge mines"),
    ["mining company", "mine"]);
  assert.equal(resolve("in the wolf ridge mining company"), null);
});
