// How an NPC goes through a fence gate: doorAssist(), which runs every
// 350 ms while it walks.
const test = require("node:test"), assert = require("node:assert/strict");
let sent = [], props;
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none,
  rcon: async (command) => {
    sent.push(command);
    if (command.includes("open=false")) props.open = false;
  } } };
const { Vec3 } = require("vec3");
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
  return { clicked, bot, async go(x, z) {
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

test("a door is clicked at its lower half, and not shut on the way",
  async () => {
    const upper = walker("oak_door", "upper");
    await upper.go(0.5, -1.4);
    assert.deepEqual(upper.clicked, []);
    const { go, clicked } = walker("oak_door");
    await go(0.5, -1.4);
    await go(0.5, 4.5);
    assert.deepEqual([clicked, sent], [[-1.4], []]);
  });

test("a gate that the NPC opened but left is shut too", async () => {
  const { go } = walker();
  await go(0.5, -1.4);
  await go(3, -2.4);
  assert.equal(sent.length, 1);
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
