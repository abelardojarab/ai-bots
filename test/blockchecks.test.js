// What the town does by what the bots see, with a stub of lib/core.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const sent = [], files = { "storehouse.json": { categories: {},
  hives: [[1, 70, 0], [2, 70, 0]] } };
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log() {}, writeJSON() {},
  readJSON: (file, fallback) => files[file.split("/").at(-1)] ?? fallback,
  rcon: async (command) => {
    sent.push(command);
    return null;
  } } };
const { TownContext, setGlobalContext } = require("../lib/context");
const { Labels } = require("../lib/labels");
const { Villagers } = require("../lib/villagers");
const { collectHoney } = require("../lib/storehouse");

// Sets the blocks that the bots see: { "x y z": [name, states] }; any other
// place is air, or not loaded when blocks is null.
function see(blocks) {
  sent.length = 0;
  setGlobalContext(new TownContext({ team: { blockAt: (x, y, z) => {
    if (!blocks) return null;
    const [name, states = {}] = blocks[`${x} ${y} ${z}`] ?? ["air"];
    return { name, getProperties: () => states };
  } } }));
}
const asked = () => sent.filter((command) => /^execute if/.test(command));

test("a sign that is gone or of another wood is put back", async () => {
  const label = { kind: "wall", facing: "east", x: 1, y: 70, z: 1,
    title: "Inn" };
  for (const [name, rebuilt] of [["dark_oak_wall_sign", false],
    ["oak_wall_sign", true], ["air", true]]) {
    see({ "1 70 1": [name] });
    assert.equal(await new Labels().place(label), rebuilt, name);
    assert.deepEqual(asked(), []);
  }
  see(null);
  assert.equal(await new Labels().place(label), false, "nobody can tell");
});

test("only full beehives give honey", async () => {
  see({ "1 70 0": ["beehive", { honey_level: 5 }],
    "2 70 0": ["beehive", { honey_level: 4 }] });
  await collectHoney();
  assert.deepEqual(sent.filter((command) => /^setblock/.test(command)),
    ["setblock 1 70 0 minecraft:beehive[facing=south,honey_level=0] "
      + "replace"]);
});

test("a spot beside a villager's place has ground and room for it",
  async () => {
    see({ "1 69 0": ["stone"], "1 70 0": ["stone"], "1 71 0": ["stone"],
      "-1 69 0": ["stone"], "-1 71 0": ["stone"], "0 69 1": ["stone"] });
    assert.deepEqual(await new Villagers(() => ({})).standSpot(
      { x: 0, y: 70, z: 0 }), { x: 0, y: 70, z: 1 });
    assert.deepEqual(sent, []);
  });
