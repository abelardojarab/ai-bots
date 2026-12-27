// The mayor's decision on more land (lib/npc/expansion.js) and the land
// office's part in it. A stub takes lib/core.js's place (it needs the live
// secrets); its chatLLM answers reply, or fails when that is null.
const test = require("node:test");
const assert = require("node:assert/strict");
const asked = [];
let reply = null;
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, sleep: async () => {}, readJSON: (_, fallback) => fallback,
  chatLLM: async (_, __, request) => {
    asked.push(JSON.parse(request));
    return reply ?? Promise.reject(new Error("no answer"));
  } } };
const { setGlobalContext } = require("../lib/context");
const { LandOffice } = require("../lib/landoffice");
const { Todo } = require("../lib/todo");
const { constructionMethods } = require("../lib/construction");
const { methods, EXTRA } = require("../lib/npc");
const { Routes } = require("../lib/routes");

const MEADOW = { name: "Meadow", what: "grass", x1: 100, x2: 119, z1: 0,
  z2: 19 };
const ROCKS = { name: "Rocks", what: "stone", x1: 200, x2: 219, z1: 0,
  z2: 19 };
const FAR = { name: "Far", what: "unknown", x1: 300, x2: 319, z1: 0,
  z2: 19 };

// Returns a town with a paved city, the three districts (nobody sees Far,
// Rocks has no level ground), its mayor and a builder.
function town(districts = [MEADOW, ROCKS, FAR]) {
  asked.length = 0;
  const said = [], queued = [], remaps = [];
  const mayor = { ...methods, name: "Gemini", cfg: { llm: {} },
    bot: { entity: {} }, say: async (text) => said.push(text),
    enqueue: (task) => queued.push(task) };
  const context = { state: { claims: [] }, saveState: () => {},
    allPlaces: () => ({}), playerBuilds: { data: { notes: [] } },
    behaviors: { mainPlaces: [], roles: { mayor: "Gemini" }, land: {
      refusals: 3, city: [{ x1: 0, x2: 19, z1: 0, z2: 19 }], districts } },
    todo: new Todo("mock"), works: { requestRemap: () => remaps.push(1) },
    team: { get: () => mayor, humans: () => [], work: { entries: [] },
      blockAt: (x, y) => {
        if (x >= 300) return null;
        const top = x >= 200 ? 60 + 3 * (x % 5) : 68;
        return { name: y > top ? "air" : x < 100 ? "bricks"
          : "grass_block" };
      } } };
  context.land = new LandOffice(context);
  setGlobalContext(context);
  const builder = { ...constructionMethods, ...methods, name: "Qwen",
    cfg: {}, ctx: context, say: async () => {},
    bot: { entity: { position: { x: 1, z: 1 } } } };
  return { context, mayor, builder, said, queued, remaps };
}
const fail = (builder, what = "a 5x5 hut") =>
  assert.rejects(builder.designBuild(what, null), /no free (site|plot)/);

test("the third refusal has the mayor decide, once", async () => {
  const { builder, queued, context } = town();
  await fail(builder);
  await fail(builder);
  assert.deepEqual(queued, []);
  await fail(builder, "a 7x7 barn");
  assert.equal(queued.length, 1);
  await fail(builder);
  assert.deepEqual(queued, [{ type: "expand", duty: true }]);
  assert.deepEqual(context.state.land.refusals.map(({ what }) => what),
    ["a 5x5 hut", "a 5x5 hut", "a 7x7 barn", "a 5x5 hut"]);
});

test("a build that belongs at its spot is no reason to grow", async () => {
  const { builder, context } = town();
  await fail(builder, "oak stairs at 3 4");
  assert.deepEqual(context.state.land.refusals, []);
});

test("while the mayor is away the next refusal asks again", async () => {
  const { builder, mayor, queued } = town();
  mayor.bot = null;
  for (let i = 0; i < 3; i++) await fail(builder);
  assert.deepEqual(queued, []);
  mayor.bot = { entity: {} };
  await fail(builder);
  assert.equal(queued.length, 1);
});

test("a district the mayor adds has plots, and the jobs go on", async () => {
  const { builder, context, mayor, said, remaps } = town();
  const { todo, land, state } = context;
  const [waits, dropped, other, done] = ["build a hut", "build a barn",
    "fix the oven", "build a shed"].map((text) => todo.add(text, "p1"));
  todo.update(waits.id, { status: "blocked", retries: 2, noLand: true });
  todo.update(done.id, { status: "done", noLand: true });
  todo.update(dropped.id, { status: "abandoned", noLand: true });
  todo.update(other.id, { status: "blocked" });
  await fail(builder);
  reply = 'Sure: {"district": "Meadow", "why": "We need huts."} {ok';
  const decision = EXTRA.expand.call(mayor);
  assert.equal(land.deciding, true);
  assert.equal(await decision, "opened the Meadow, 2 jobs go on");
  assert.deepEqual(asked, [{ refusals: ["Qwen: a 5x5 hut"], districts: [
    { name: "Meadow", what: "grass", largest: 15 },
    { name: "Far", what: "unknown", largest: null }] }]);
  assert.deepEqual(state.land, { districts: ["Meadow"], refusals: [] });
  assert.deepEqual([waits.status, waits.retries, dropped.status,
    other.status, done.status], ["open", 0, "open", "blocked", "done"]);
  assert.equal(remaps.length, 1);
  assert.equal(land.deciding, false);
  assert.equal(said.length, 1);
  assert.match(said[0], /the Meadow is now building land\. We need huts\./);
  assert.deepEqual(land.districts(), [MEADOW]);
  const plot = await builder.plotFor("a hut", { want: 5, least: 5 }, null);
  assert.equal(plot.x1, 101);
  assert.match(mayor.mainPlacesText(), /outside the walls: Meadow\./);
  const routes = new Routes({ behaviors: { walls: { outer: [[0, 0],
    [19, 19]] } } });
  routes.districts = () => land.districts();
  assert.deepEqual(routes.bounds(), { x1: -4, x2: 123, z1: -4, z2: 23 });
});

test("a no, or a name that is not on offer, adds nothing", async () => {
  for (const district of ["none", "Rocks", "Atlantis"]) {
    const { context, mayor, said, remaps } = town();
    context.land.refused("Qwen", "a hut");
    const item = context.todo.add("build a hut", "p1");
    context.todo.update(item.id, { status: "blocked", noLand: true });
    reply = JSON.stringify({ district, why: "Enough huts." });
    assert.equal(await mayor.expandCity(), "the city keeps its size");
    assert.deepEqual(context.state.land, { districts: [], refusals: [] });
    assert.equal(remaps.length, 0);
    assert.deepEqual([item.status, item.noLand], ["blocked", false]);
    assert.equal(said.length, 1);
    assert.match(said[0], /keeps its size for now\. Enough huts\./);
  }
});

test("without an answer the refusals stay, so the next one asks again",
  async () => {
    const { context: { land, state }, mayor } = town();
    land.refused("Qwen", "a hut");
    land.deciding = true;
    reply = null;
    await assert.rejects(mayor.expandCity(), /no answer/);
    assert.equal(state.land.refusals.length, 1);
    assert.equal(land.deciding, false);
  });

test("with no district left the players are asked", async () => {
  const { context, mayor, said } = town([ROCKS]);
  context.land.refused("Qwen", "a hut");
  const item = context.todo.add("build a hut", "p1");
  context.todo.update(item.id, { status: "blocked", noLand: true });
  assert.equal(await mayor.expandCity(), "no district left to open");
  assert.deepEqual(asked, []);
  assert.deepEqual(context.state.land.refusals, []);
  assert.equal(said.length, 1);
  assert.equal(item.noLand, false);
  assert.match(said[0], /Please tell us where the city may grow/);
});

test("a to-do without a plot waits, and no model rewords it", async () => {
  // what the mayor decided before the to-do is looked at
  for (const [what, district, status, noLand, reworded] of [
    ["a 5x5 hut", undefined, "blocked", true, 0],
    ["a 5x5 hut", "Meadow", "open", undefined, 0],
    ["a 5x5 hut", null, "blocked", false, 0],
    ["oak stairs at 3 4", undefined, "blocked", undefined, 1]]) {
    const { context, builder } = town();
    const { todo, land, team } = context;
    const item = todo.add("build it", "p1"), synced = [];
    item.retries = 1;
    builder.syncWithMayorToUnblock = async () => synced.push(1);
    const started = Date.now();
    await fail(builder, what);
    if (district !== undefined) {
      land.decide(district);
      land.decide(null); // a later decision, not on this refusal
    }
    team.work.entries = [{ by: "Qwen", started, type: "design",
      todo: item.id, status: "failed" }];
    await builder.todoCheck({ item: item.id, started });
    assert.deepEqual([item.status, item.noLand, synced.length],
      [status, noLand, reworded]);
    if (status === "open") assert.equal(item.retries, 0);
    assert.equal(land.answerTo("Qwen", Date.now() + 1), null);
    // it got nothing done after that, but no job of it failed
    team.work.entries = [];
    synced.length = 0;
    await builder.todoCheck({ item: item.id, started });
    assert.equal(synced.length, 1);
  }
});

test("a restart keeps the districts and the refusals", () => {
  const { context } = town();
  const kept = { districts: ["Meadow"], refusals: [{ what: "a hut" }] };
  context.state.land = kept;
  assert.deepEqual(new LandOffice(context).districts(), [MEADOW]);
  assert.equal(context.state.land, kept);
});

test("the mayor sees the last ten refusals, and need not say why",
  async () => {
    const { context: { land }, mayor, said } = town();
    for (let i = 1; i <= 12; i++) land.refused("Qwen", `hut ${i}`);
    reply = '{"district": "none"}';
    await mayor.expandCity();
    assert.equal(asked.length, 1);
    assert.equal(asked[0].refusals.length, 10);
    assert.equal(asked[0].refusals[9], "Qwen: hut 12");
    assert.deepEqual(said, ["The city keeps its size for now. "]);
  });
