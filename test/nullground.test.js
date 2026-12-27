// A place asked as plain coordinates may have no known ground (y null): a
// walk aims at the bot's own level, a teleport goes nowhere rather than
// guess.
const test = require("node:test");
const assert = require("node:assert/strict");
const rconned = [];
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none, sleep: async () => {},
  rcon: async (command) => { rconned.push(command); return ""; },
  locate: async () => ({ x: 0, y: 69, z: 0 }) } };
const { TownContext, setGlobalContext } = require("../lib/context");
const { methods } = require("../lib/npc");

const STOP = new Error("stop after the walk");
const paths = [];

// Returns an NPC standing at y 71.2 in a town where "-45 202" is a place
// whose ground is ground (null: unknown), and what it walked to and said.
function makeNpc(ground, humans = []) {
  setGlobalContext(new TownContext({ behaviors: {}, freeRoam: () => false,
    findPlace: () => ["-45 202", { x: -45, y: ground, z: 202 }],
    works: { newPath: async (_, request) => {
      paths.push(request);
      return { ok: false, why: "a lake" };
    } },
    team: { snapshot: { players: {} }, get: () => null,
      humans: () => humans } }));
  const walked = [], said = [];
  const bot = { entity: { position: { x: 0, y: 71.2, z: 0 } } };
  rconned.length = 0;
  paths.length = 0;
  return { walked, said, npc: { ...methods, name: "Qwen", bot,
    resolveArea: () => null, say: async (text) => said.push(text),
    walkRoute: async (target) => { walked.push(target); },
    blockName: () => { throw STOP; }, settle: async () => {} } };
}

test("gotoPlace walks to a known ground and, without one, to the bot's own",
  async () => {
    for (const [ground, level] of [[66, 66], [0, 0], [null, 71]]) {
      const { walked, npc } = makeNpc(ground);
      await npc.gotoPlace("-45 202");
      assert.equal(walked.length, 1);
      assert.deepEqual(walked[0], { x: -44.5, y: level, z: 202.5 });
    }
  });

test("tpto goes to a known ground and refuses a place without one",
  async () => {
    const { said, npc } = makeNpc(66);
    await npc.tpto({ text: "-45 202" });
    assert.deepEqual(rconned, ["tp Qwen -44.5 66 202.5"]);
    const unknown = makeNpc(null);
    await unknown.npc.tpto({ text: "-45 202" });
    assert.deepEqual(rconned, []);
    assert.equal(unknown.said.length, 1);
    assert.match(unknown.said[0], /can't see the ground/);
    assert.equal(said.length, 0);
  });

test("an admin tp goes to a known ground and nowhere without one",
  async () => {
    for (const [ground, sent] of [[66, ["tp Al -44.5 66 202.5"]], [null, []]]) {
      const { said, npc } = makeNpc(ground, ["Al"]);
      npc.bot.players = { Al: {} };
      await npc.admin({ player: "Al", arg: "tp Al to the dock" });
      assert.deepEqual(rconned, sent);
      assert.equal(said.length, 1);
    }
  });

test("mapInside and path aim at the bot's own level without a ground",
  async () => {
    const { walked, npc } = makeNpc(null);
    await assert.rejects(npc.mapInside("-45 202"), STOP);
    assert.equal(walked.length, 1);
    assert.equal(walked[0].y, 71);
    const route = makeNpc(null);
    await route.npc.pathTask({ message: "a path to -45 202", text: "" });
    assert.equal(paths.length, 1);
    assert.equal(paths[0].to.y, 71);
  });
