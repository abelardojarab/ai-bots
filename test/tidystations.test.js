// The tidystations job in a stub town: a smoker at y 69, z 0 and every
// tenth x (a cauldron at x 40), all else air. A stub takes lib/core.js's
// place (it needs the live secrets).
const test = require("node:test");
const assert = require("node:assert/strict");
const sent = [], sites = {};
let refused = null;
require.cache[require.resolve("../lib/core")] = { exports: {
  log: () => {}, sleep: async () => {}, readJSON: (_, fallback) => fallback,
  rcon: async (command) => {
    sent.push(command);
    const [, uuid, memory] = command
      .match(/^data get entity (\S+) \S+"minecraft:(\w+)"/) ?? [];
    if (command === refused) return null;
    if (memory && memory === refused) return "Incorrect argument for command";
    if (uuid === "u4") return "No entity was found";
    const site = sites[`${uuid} ${memory}`];
    if (site) return `Ann has the following entity data: [I; ${site}, 69, 0]`;
    if (uuid) return "Found no elements matching Brain";
    if (command === "data get block 40 69 0") {
      return "The target block is not a block entity";
    }
    return /^setblock/.test(command) ? "Changed the block"
      : "1, 2, 3 has the following block data: {Items: []}";
  } } };
const { setGlobalContext } = require("../lib/context");
const { EXTRA } = require("../lib/npc/actions");

// Runs the job on the smokers at the given x and returns what it did.
// changes.far is an x that loads, with the villager u2, once the NPC is
// there; room is what the storehouse takes.
async function tidy(context, spots, changes = {}) {
  const { far, room = 9, uuids = ["u1", "u3", "u4"], bot = {},
    stations } = changes;
  sent.length = 0;
  const undo = [], stock = [], loaded = new Set();
  context.mock.method(require("node:fs"), "appendFileSync",
    (file, line) => undo.push([file, line]));
  setGlobalContext({ behaviors: { workshop: { loom: [100, 69, 0] } },
    villagers: { knownSites: () => new Set(["30,69,0"]),
      list: () => [{ uuid: "u4" }, { uuid: "u3" }],
    allUuids: async () => uuids && [...uuids, ...loaded] },
    inventory: { refresh: async () => {},
      deposit: async (item) => (stock.length < room ? stock.push(item) : 0),
      withdraw: async () => stock.pop() },
    team: { blockAt: (x, y, z) => (x === 90 || (x === far && !loaded.size)
      ? null : { name: y !== 69 || z !== 0 || x % 10 ? "air"
        : x === 40 ? "cauldron" : "smoker",
      getProperties: () => (x === 40 ? {}
        : { facing: "north", lit: false }) }) } });
  const message = await EXTRA.tidystations.call({ name: "Qwen",
    settle: async () => loaded.add("u2"), ...bot },
  { stations: stations ?? spots.map((x) => [x, 69, 0]) });
  return { message, undo, stock,
    moved: sent.filter((each) => /^tp /.test(each)),
    cleared: sent.filter((each) => /^setblock/.test(each)) };
}
Object.assign(sites, { "u1 job_site": 10, "u1 potential_job_site": 20,
  "u2 job_site": 60, "u2 potential_job_site": 70 });

test("spare stations are stored with a line to undo each; the town workshop's "
  + "and claimed ones, also by a villager that loads on the way, stay",
async (context) => {
  const { message, undo, stock, moved, cleared } = await tidy(context,
    [10, 20, 30, 40, 50, 60, 70, 90, 100], { far: 50 });
  const why = (x) => `smoker ${x} 69 0: it is in use`;
  assert.equal(message, "stations: stored 2 of 9, checked 9; left " +
    [...[10, 20, 30, 60, 70].map(why), "90 69 0: not loaded", why(100)]
      .join("; "));
  assert.deepEqual(stock, ["cauldron", "smoker"]);
  assert.deepEqual(moved, ["tp Qwen 50 75 0", "tp Qwen 90 75 0"]);
  assert.deepEqual(cleared,
    [40, 50].map((x) => `setblock ${x} 69 0 minecraft:air`));
  assert.deepEqual(undo.map(([, line]) => line),
    ["setblock 40 69 0 minecraft:cauldron\n",
      "setblock 50 69 0 minecraft:smoker[facing=north,lit=false]\n"]);
  assert.match(undo[0][0], /backups\/stations_UNDO_[-0-9T]+\.txt$/);
});

test("a station stays when the storehouse is full or it can't be removed",
  async (context) => {
    refused = "setblock 40 69 0 minecraft:air";
    const { message, undo, stock } = await tidy(context, [40, 50, 80],
      { room: 1 });
    refused = null;
    assert.match(message, /stored 1 of 3, .* 40 69 0: it could not .* full$/);
    assert.deepEqual([undo.length, stock.length], [1, 1]);
  });

test("nothing is stored without a count of the villagers, a list or after "
  + "a stop", async (context) => {
  const left = async (changes) => {
    const { message, cleared } = await tidy(context, [40], changes);
    assert.deepEqual(cleared, []);
    return message;
  };
  assert.match(await left({ uuids: null }), /checked 0; left the rest: vill/);
  for (const memory of ["job_site", "potential_job_site"]) {
    refused = memory;
    assert.match(await left({}), /checked 0; left the rest: villagers not/);
  }
  refused = "job_site";
  assert.match(await EXTRA.drystations.call({}, {}), /^stations: left all/);
  refused = null;
  assert.equal(await left({ bot: { cancel: true } }),
    "stations: stored 0 of 1, checked 0");
  assert.equal(await left({ stations: "x" }),
    "stations: stored 0 of 0, checked 0");
});
