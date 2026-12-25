// How the NPCs keep out of deep water, with a stub of lib/core.js.
const test = require("node:test"), assert = require("node:assert/strict");
const sent = [];
let answer = () => "";
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, fallback) => fallback,
  locate: async () => ({ x: 0.5, y: 108, z: 0.5, yaw: 0 }),
  rcon: async (command) => { sent.push(command);
    return answer(command); } } };
const { TownContext, setGlobalContext } = require("../lib/context");
const { methods } = require("../lib/npc");

// The sea up to y 62, with land up to y 64 from x = shore on.
function sea(shore, loaded = true, cover = "air") {
  setGlobalContext(new TownContext({ behaviors: { walking: {
    frontDistance: 2, teleportBeyond: 300 }, deepZones: [] },
  team: { blockAt: (x, y) => {
    if (!loaded) return null;
    const name = x >= shore && y <= 64 ? "dirt" : y <= 62 ? "water"
      : x >= shore && y === 65 ? cover : "air";
    return { name, boundingBox: name === "dirt" ? "block" : "empty" };
  } } }));
}
const WHO = { x: 0.5, y: 108, z: 0.5, yaw: 0 };
const place = () => methods.meetingPlace.call({ ...methods }, "Abe", WHO);

test("a player in the air is met on the nearest ground", async () => {
  sea(6);
  const { x, y, z } = await place();
  assert.deepEqual([x, y, z], [6.5, 65, 0.5]);
  const above = (height) => methods.groundNear({ ...WHO, y: height });
  assert.deepEqual([above(63), above(64)], [null, null],
    "not inside the ground");
  assert.equal(above(65).y, 65);
  assert.equal(above(127).y, 65, "64 blocks down");
  assert.equal(above(128), null);
  sea(6, true, "poppy");
  assert.equal(above(108).y, 65, "among flowers");
  sea(6, true, "fire");
  assert.equal(above(108), null);
});

test("a player on the ground is met before them", async () => {
  sea(-50);
  const front = await methods.meetingPlace.call({ ...methods }, "Abe",
    { ...WHO, y: 65 });
  assert.deepEqual([front.x, front.y], [0.5, 65]);
  assert.notEqual(front.z, 0.5);
  const beside = await methods.meetingPlace.call({ ...methods }, "Abe",
    { ...WHO, y: 65, z: 2.5, yaw: 90 });
  assert.equal(beside.z, 2.5);
  assert.notEqual(beside.x, 0.5);
});

test("nobody swims out to a player over the sea", async () => {
  const said = [], walked = [];
  const npc = { ...methods, name: "Qwen",
    bot: { entity: { position: { x: 90, y: 69, z: 0 } } },
    say: async (text) => said.push(text),
    walkRoute: async (target) => walked.push(target) };
  for (const loaded of [true, false]) {
    sea(40, loaded);
    answer = () => "Test passed";
    for (const go of ["comeToPlayer", "teleportToPlayer"]) {
      sent.length = 0;
      await npc[go]("Abe");
      assert.ok(!sent.some((command) => /^tp /.test(command)));
    }
  }
  assert.deepEqual([said.length, walked], [4, []]);
});

test("a player over land out of sight is gone to where they are",
  async () => {
    sea(40, false);
    answer = () => "Test failed";
    assert.deepEqual(await place(), { x: 0.5, y: 108, z: 0.5 });
});

test("a bot in water swims up while it goes nowhere", () => {
  const keys = [];
  let moving = false;
  const npc = { ...methods, bot: { entity: { isInWater: true },
    pathfinder: { isMoving: () => moving },
    setControlState: (key, on) => keys.push(`${key} ${on}`) } };
  npc.float();
  npc.float();
  assert.deepEqual(keys, ["jump true"]);
  npc.bot.entity.isInWater = false;
  npc.float();
  assert.deepEqual(keys, ["jump true", "jump false"]);
  // a game, its bed or a way to go takes the key back, once
  npc.bot.entity.isInWater = true;
  for (const [begin, end] of [
    [() => { npc.playing = true; }, () => { npc.playing = false; }],
    [() => { npc.sleepingNow = true; }, () => { npc.sleepingNow = false; }],
    [() => { moving = true; }, () => { moving = false; }]]) {
    keys.length = 0;
    npc.float();
    begin();
    npc.float();
    npc.float();
    assert.deepEqual(keys, ["jump true", "jump false"]);
    end();
  }
  // it lost the connection while it floated
  npc.float();
  keys.length = 0;
  npc.bot = { ...npc.bot, floating: undefined };
  npc.float();
  assert.deepEqual(keys, ["jump true"]);
  npc.bot = { entity: null };
  npc.float();
  npc.bot = null;
  npc.float();
  assert.equal(keys.length, 1);
});

test("one stuck in the water gets ashore, home only if that fails",
  async () => {
    sea(6);
    for (const [reply, home, state] of [["Spread 1 entity", 0, {}],
      ["Could not spread", 1, {}], ["", 1, {}],
      ["Spread 1 entity", 1, { diedAt: 1 }]]) {
      let went = 0;
      sent.length = 0;
      answer = () => {
        assert.equal(npc._rescuing, true);
        return reply;
      };
      const position = { x: 0, y: 62, z: 0, floored: () => position,
        clone: () => position, distanceTo: () => 0 };
      const npc = { ...methods, name: "Qwen", _wetSince: 1,
        _progress: { pos: position, at: 1 }, ...state,
        bot: { entity: { position, isInWater: true }, on() {},
          blockAt: () => ({ name: "water" }) },
        rescueHome: async () => { went++; } };
      await npc.rescueTick();
      assert.equal(went, home);
      assert.equal(Boolean(npc._rescuing), false);
      assert.equal(npc._wetSince === null, !home);
      assert.equal(sent.length > 0, !state.diedAt);
    }
  });
