const test = require("node:test");
const assert = require("node:assert/strict");
const { pathRepair } = require("../lib/pathdebris");

test("a clean path is left alone", () => {
  assert.deepEqual(pathRepair("dirt_path", ["air", "air"]),
    { clear: [], tool: null, pave: false });
});

test("sand or gravel dropped on a path is dug with a shovel", () => {
  for (const pile of ["sand", "gravel"]) {
    assert.deepEqual(pathRepair("dirt_path", [pile, "air"]),
      { clear: [1], tool: "shovel", pave: false }, pile);
  }
});

test("a dirt pile that grassed over is debris too", () => {
  assert.deepEqual(pathRepair("dirt_path", ["grass_block", "air"]),
    { clear: [1], tool: "shovel", pave: false });
  assert.deepEqual(pathRepair("dirt_path", ["dirt", "grass_block"]).clear,
    [2, 1]);
});

test("a two-block pile is dug top first, with the pickaxe for rubble", () => {
  const repair = pathRepair("dirt_path", ["dirt", "cobblestone"]);
  assert.deepEqual(repair.clear, [2, 1]);
  assert.equal(repair.tool, "pickaxe");
  assert.equal(pathRepair("dirt_path", ["cobblestone", "dirt"]).tool,
    "pickaxe");
});

test("a path cell turned to sand or gravel is laid back as path", () => {
  assert.equal(pathRepair("sand", ["air", "air"]).pave, true);
  assert.equal(pathRepair("gravel", ["dirt", "air"]).pave, true);
});

test("an unloaded block over a worn path is not dug and still paved", () => {
  assert.deepEqual(pathRepair("sand", [undefined, undefined]),
    { clear: [], tool: null, pave: true });
});

test("debris under an arch is dug and the cell paved", () => {
  assert.deepEqual(pathRepair("dirt", ["dirt", "oak_planks"]),
    { clear: [1], tool: "shovel", pave: true });
});

test("a worn cell under a real block is never paved or dug", () => {
  const nothing = { clear: [], tool: null, pave: false };
  assert.deepEqual(pathRepair("grass_block", ["oak_planks", "air"]), nothing);
  assert.deepEqual(pathRepair("grass_block", ["oak_planks", "dirt"]),
    nothing);
});

test("dirt higher up over open air is a bridge or a roof, not debris", () => {
  assert.deepEqual(pathRepair("dirt_path", ["air", "dirt"]),
    { clear: [], tool: null, pave: false });
  assert.deepEqual(pathRepair("grass_block", ["air", "cobblestone"]),
    { clear: [], tool: null, pave: true });
});

test("a floor or street that is no path is never dug or paved", () => {
  const nothing = { clear: [], tool: null, pave: false };
  assert.deepEqual(pathRepair("stone_bricks", ["air", "air"]), nothing);
  assert.deepEqual(pathRepair("stone_bricks", ["dirt", "air"]), nothing);
  assert.deepEqual(pathRepair("cobblestone", ["cobblestone", "air"]),
    nothing);
});
