// How an NPC goes through a fence gate: doorAssist(), which runs every
// 350 ms while it walks.
const test = require("node:test"), assert = require("node:assert/strict");
let sent = [], props = {}, logged = [];
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: (name, text) => logged.push(text), readJSON: (file, none) =>
    require("../lib/core").doors ?? none,
  rcon: async (command) => {
    sent.push(command);
    if (command.includes("open=false")) props.open = false;
    return command.startsWith("execute positioned 1.5")
      ? "Changed the block at 1, 2, 3" : "Test passed";
  }, sleep: async () => {} } };
const { Vec3 } = require("vec3");
const { setGlobalContext } = require("../lib/context");
const { movementMethods, opensByHand } = require("../lib/npc/movement");

// Returns an NPC that walks south past or through a block at 0 69 0, with
// what it clicked; go(x, z) puts it there and lets it look for doors.
function walker(name = "oak_fence_gate", half = "lower") {
  sent = [];
  props = { facing: "south", open: false, powered: false,
    ...(/_door$/.test(name) ? { half, hinge: "left" } : { in_wall: false }) };
  const block = { name, getProperties() { return { ...props }; } };
  const position = new Vec3(0.5, 69, -2);
  const clicked = [], bot = { registry: { blocksByName: {
    [name]: { id: 1, name } } },
  entity: { position, velocity: new Vec3(0, 0, 0.2), yaw: Math.PI },
  pathfinder: { goal: {}, isMoving: () => true },
  blockAt: () => block,
  findBlocks: ({ matching, maxDistance }) => (matching.includes(1)
    && position.distanceTo(new Vec3(0, 69, 0)) <= maxDistance
    ? [new Vec3(0, 69, 0)] : []),
  activateBlock: async () => { clicked.push(position.z); props.open = true; } };
  const npc = { ...movementMethods, bot };
  return { clicked, bot, npc, async go(x, z) {
    Object.assign(position, { x, z });
    await npc.doorAssist();
  } };
}

test("a gate on the way is opened once, and shut behind the NPC", async () => {
  const { go, clicked } = walker();
  for (const z of [-3, -1.4, -1.3, -0.9, 0.5, 1.2]) await go(0.5, z);
  assert.deepEqual(clicked, [-1.4]);
  assert.deepEqual(sent, [], "not while it stands before it or in it");
  await go(0.5, 2.2);
  assert.deepEqual(sent, ["execute if block 0 69 0 minecraft:oak_fence_gate "
    + "run setblock 0 69 0 minecraft:oak_fence_gate[facing=south,"
    + "open=false,powered=false,in_wall=false]"]);
  await go(0.5, 2.3);
  assert.equal(sent.length, 1);
  assert.deepEqual(clicked, [-1.4], "it does not open again behind it");
});

test("an NPC that stands still looks where it goes", async () => {
  const { go, bot, clicked } = walker();
  bot.entity.velocity = new Vec3(0, 0, 0);
  await go(0.5, -1.4);
  await go(0.5, 2.2);
  assert.deepEqual([clicked, sent.length], [[-1.4], 1]);
});

test("an NPC that looks aside goes through a gate on its way", async () => {
  const { go, bot, clicked } = walker();
  bot.entity.yaw = Math.PI / 2;
  await go(0.5, -1.4);
  await go(0.5, 2.2);
  assert.deepEqual([clicked, sent.length], [[-1.4], 1]);
});

test("a door is clicked at its lower half, and shut behind the NPC",
  async () => {
    const upper = walker("oak_door", "upper");
    await upper.go(0.5, -1.4);
    assert.deepEqual(upper.clicked, []);
    const { go, clicked } = walker("oak_door");
    await go(0.5, -1.4);
    await go(0.5, 1.2);
    assert.deepEqual([clicked, sent], [[-1.4], []]);
    await go(0.5, 2.2);
    assert.deepEqual(sent, ["execute if block 0 69 0 minecraft:oak_door run "
      + "setblock 0 69 0 minecraft:oak_door[facing=south,open=false,"
      + "powered=false,half=lower,hinge=left]"]);
  });

test("a gate that the NPC opened but left is shut too", async () => {
  const { go } = walker();
  await go(0.5, -1.4);
  await go(3, -2.4);
  assert.equal(sent.length, 1);
});

test("a door opened from afar stays open until the NPC is through",
  async () => {
    const { go, npc, bot, clicked } = walker("oak_door");
    setGlobalContext({ team: { blockAt: () => null } });
    Object.assign(bot, { lookAt: async () => {}, swingArm() {} });
    Object.assign(npc, { passGates: async () => {},
      passDoor: async () => {}, doorBetween: () => true });
    await go(0.5, -4.5);
    const core = require("../lib/core");
    const lower = "minecraft:oak_door[open=false]";
    core.doors = { doors: [{ x: 0, y: 69, z: 0, lower, upper: lower }] };
    try {
      await npc.openDoorsToward({ x: 0.5, y: 69, z: 5 });
    } finally {
      delete core.doors;
    }
    sent = [];
    // the bot sees the door open a little later
    for (const z of [-4, -3.2, -1]) await go(0.5, z);
    assert.deepEqual([sent, clicked], [[], []]);
    await go(0.5, 2.2);
    assert.equal(sent.length, 1);
    // one it opened but then left
    npc.openedDoors.set("0,69,0", new Vec3(0, 69, 0));
    await go(0.5, -7);
    assert.equal(sent.length, 1);
    await go(0.5, -8);
    assert.equal(sent.length, 2);
  });

test("doors left open are shut, not those of iron", async () => {
  const { townGuardMethods } = require("../lib/npc/townguard");
  const core = require("../lib/core");
  const lower = "minecraft:oak_door[powered=true,open=false,half=lower]";
  const doors = [{ x: 1, y: 2, z: 3, lower }, { x: 4, y: 5, z: 6 },
    { x: 7, y: 8, z: 9, lower: lower.replace("oak", "iron") }];
  sent = [];
  logged = [];
  try {
    for (const [known, shut] of [[doors, 1],
      [[{ x: 4, y: 5, z: 6, lower }], 0]]) {
      core.doors = { doors: known };
      assert.equal(await townGuardMethods.shutDoors.call({ name: "Qwen" }),
        shut);
    }
  } finally {
    delete core.doors;
  }
  assert.deepEqual(logged, ["shut 1 doors that stood open"]);
  const state = (open) =>
    `minecraft:oak_door[powered=false,open=${open},half=lower]`;
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0], "execute positioned 1.5 2 3.5 unless entity "
    + `@a[distance=..3] if block 1 2 3 ${state(true)} run setblock 1 2 3 `
    + state(false));
});

test("a gate beside the way stays shut, a door there opens", async () => {
  for (const [name, clicks] of [["oak_fence_gate", []], ["oak_door", [-1]]]) {
    const { go, clicked } = walker(name);
    await go(1.5, -1);
    assert.deepEqual(clicked, clicks);
  }
});

test("NPCs open wooden doors and gates, no iron door", () => {
  assert.deepEqual(["oak_door", "oak_fence_gate", "iron_door", "oak_fence",
    "oak_trapdoor"].filter(opensByHand), ["oak_door", "oak_fence_gate"]);
});
