// What the town does by what the bots see, with a stub of lib/core.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const sent = [], files = { "storehouse.json": { categories: {},
  hives: [[1, 70, 0], [2, 70, 0]] } };
let replyTo = () => null;
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log() {}, writeJSON() {},
  sleep: async () => {},
  readJSON: (file, fallback) => files[file.split("/").at(-1)] ?? fallback,
  rcon: async (command) => {
    sent.push(command);
    return replyTo(command);
  } } };
const { TownContext, setGlobalContext } = require("../lib/context");
const { Labels } = require("../lib/labels");
const { News } = require("../lib/news");
const { Villagers } = require("../lib/villagers");
const { methods } = require("../lib/npc");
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

test("a closed door in the way is opened, an open one is not", async () => {
  const door = (half) => `minecraft:oak_door[half=${half},open=false]`;
  files["doors.json"] = { doors: [{ x: 0, y: 69, z: 3, facing: "north",
    lower: door("lower"), upper: door("upper") }] };
  const passed = [];
  const npc = { ...methods, name: "Qwen", passGates: async () => {},
    passDoor: async ({ z }) => passed.push(z),
    bot: { entity: { position: { x: 0.5, y: 69, z: 0.5 } }, swingArm() {},
      lookAt: async () => {} } };
  for (const [open, commands] of [[false, 3], [true, 0]]) {
    see({ "0 69 3": ["oak_door", { open }] });
    assert.equal(await npc.openDoorsToward({ x: 0.5, y: 69, z: 6 }), 1);
    assert.equal(sent.length, commands, `open: ${open}`);
  }
  assert.deepEqual(passed, [3, 3]);
  see(null);
  assert.equal(await npc.openDoorsToward({ x: 5, y: 69, z: 0.5 }), 0);
  assert.deepEqual(sent, [], "a door beside the way is not asked about");
});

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

test("the Gazette's lectern is restored when it is known to be wrong",
  async () => {
    const news = new News({ team: { addWork() {} } });
    news.data = { issues: [{ number: 7 }], lectern: { x: 1, y: 70, z: 1 } };
    let restored = 0;
    news.placeLectern = async () => { restored++; };
    const good = { has_book: true, facing: "south" };
    for (const [states, reply, wanted] of [[good, "Gazette 7", 0],
      [{ ...good, has_book: false }, "Gazette 7", 1],
      [{ ...good, facing: "west" }, "Gazette 7", 2],
      [good, "Gazette 6", 3], [good, null, 3]]) {
      replyTo = () => reply;
      see({ "1 70 1": ["lectern", states] });
      await news.ensureLectern();
      assert.equal(restored, wanted);
      assert.deepEqual(asked(), []);
    }
    replyTo = () => null;
    see(null);
    await news.ensureLectern();
    assert.equal(restored, 3, "nobody can tell");
    assert.equal(sent.length, 1, "not asked again when there is no answer");
  });

test("a spot beside a villager's place has ground and room for it",
  async () => {
    see({ "1 69 0": ["stone"], "1 70 0": ["stone"], "1 71 0": ["stone"],
      "-1 69 0": ["stone"], "-1 71 0": ["stone"], "0 69 1": ["stone"] });
    assert.deepEqual(await new Villagers(() => ({})).standSpot(
      { x: 0, y: 70, z: 0 }), { x: 0, y: 70, z: 1 });
    assert.deepEqual(sent, []);
  });
