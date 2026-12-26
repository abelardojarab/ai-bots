// The places, builds, plants and studies that fail return their excuse.
const test = require("node:test");
const assert = require("node:assert/strict");
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none, sleep: async () => {},
  rcon: async () => "",
  locate: async () => ({ x: 0, y: 69, z: 0, yaw: 0 }) } };
const { TownContext, setGlobalContext } = require("../lib/context");
const { constructionMethods } = require("../lib/construction");
const floorplan = require("../lib/floorplan");
const { methods } = require("../lib/npc");
const { EXTRA } = require("../lib/npc/actions");
const schematics = require("../lib/schematics");

const HERE = { x: 0, y: 69, z: 0 };
const block = (name) => () => ({ name });

// Has Qwen run a method of its own or of EXTRA, with parts of it replaced.
// Checks that it says the excuse it returns, and returns that text.
async function excuse(method, input, parts = {}) {
  setGlobalContext(new TownContext({ behaviors: {}, skills: () => null,
    findPlace: () => null, team: { get: () => null, snapshot: { players: {} } },
    routes: { idx: () => -1 }, works: { pathSet: () => new Set() },
    ...parts.town }));
  const said = [];
  const npc = { ...constructionMethods, ...methods, name: "Qwen",
    say: async (text) => said.push(text), resolveArea: () => null,
    playerPos: async () => null, comeToPlayer: async () => {},
    goToPlayer: async () => {}, walkRoute: async () => {}, settle() {},
    beginJob() {}, endJob() {}, blockName: () => null,
    bot: { players: { Al: { entity: {} } }, blockAt: block("air"),
      entity: { position: HERE } }, ...parts.npc };
  const done = await (EXTRA[method] ?? npc[method]).call(npc, ...input);
  assert.ok(said.length);
  assert.deepEqual(done, { refused: said.at(-1) });
  return done.refused;
}

test("a job that lacks what it needs returns the excuse it says", async () => {
  const around = { npc: { playerPos: async () => HERE } };
  const failed = { town: { skills: () => (
    { get: () => null, research: async () => null }) } };
  const stone = { npc: { bot: { players: { Al: { entity: {} } },
    blockAt: block("stone"), entity: { position: HERE } } } };
  for (const [text, method, input, parts] of [
    [/don't know where "moon" is/, "goto", [{ text: "moon" }]],
    [/don't know where "moon" is/, "mapinside", [{ text: "moon" }]],
    [/no dirt path/, "path", [{ player: "Al",
      message: "a path in front of me" }]],
    [/What skill/, "learn", [{}]],
    [/library system/, "learn", [{ text: "fishing" }]],
    [/couldn't complete/, "learn", [{ text: "fishing" }], failed],
    [/Come stand by the wall/, "mural", ["Gemini (boss)"]],
    [/solid wall/, "mural", ["Al"]],
    [/open wall space/, "mural", ["Al"], stone],
    [/can't find you/, "plant", ["Al", "trees"]],
    [/plant trees on/, "plant", ["Al", "trees"], around],
    [/plant flowers on/, "plant", ["Al", "flowers"], around],
    [/can't find you/, "lightUp", ["Al"]],
    [/couldn't find a bed/, "recoverbed", [{}],
      { town: { state: { houses: {} }, beds: { recoverBed: () => null } } }],
    [/any wild horses/, "tame", [{}],
      { npc: { tameHorse: async () => null } }],
    [/What should I design/, "designBuild", [""]]]) {
    assert.match(await excuse(method, input, parts), text);
  }
});

test("a schematic that cannot be had returns the excuse", async (context) => {
  context.mock.method(schematics, "find", async () => []);
  context.mock.method(schematics, "importInbox", async () => []);
  assert.match(await excuse("schematic", [{ text: "find barn" }]), /sites/);
  assert.match(await excuse("schematic", [{ text: "import" }]), /is empty/);
  context.mock.method(schematics, "importInbox",
    async () => [{ name: "barn", error: "bad" }]);
  assert.match(await excuse("schematic", [{ text: "import" }]), /import \(bad/);
  assert.match(await excuse("schematic", [{ text: "check zzz" }]), /called "z/);
});

test("mapping a building that is not loaded returns the excuse",
  async (context) => {
    context.mock.method(floorplan, "footprint", () => ({}));
    context.mock.method(floorplan, "analyze", (get) => {
      for (let count = 0; count < 2001; count++) get(0, 0, 0);
    });
    const town = { findPlace: () => ["hall", HERE] };
    assert.match(await excuse("mapinside", [{ text: "hall" }], { town }),
      /only see part of hall/);
  });

test("an untamed animal returns the excuse, and is not listed as tame",
  async () => {
    const animals = { reg: { at: new Date().toISOString() }, list: () => [],
      find: () => ({ uuid: "u", type: "horse" }), census: async () => {},
      readOne: async () => ({ pos: HERE }),
      update: () => assert.fail("listed as tame") };
    assert.match(await excuse("animal", [{ text: "tame it" }],
      { town: { animals }, npc: { goTo: async () => {}, hold() {},
        bot: { swingArm() {}, lookAt: async () => {},
          entity: { position: HERE } } } }), /wouldn't let me tame it/);
  });
