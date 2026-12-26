// The spots the NPCs cannot walk to. A stub of lib/core.js (it needs the
// live secrets) keeps the commands and answers for the model.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
let sent = [], model = async () => "A wall is in the way.";
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, sleep: async () => {}, readJSON: (file, none) => none,
  writeJSON: () => {}, withTimeout: (promise) => promise,
  rcon: async (command) => { sent.push(command); },
  chatLLM: (...args) => model(...args) } };
const { PathFix, MAX_FIXES, KEEP, RETRY_MS } = require("../lib/pathfix");
const { setGlobalContext } = require("../lib/context");
const { pathRepairMethods, approaches } = require("../lib/npc/pathrepair");
const { wayfindingMethods } = require("../lib/npc/wayfinding");
const { movementMethods } = require("../lib/npc/movement");

const T = { x: 10, y: 69, z: 20 }, FROM = { x: 0.5, y: 69, z: 0.5 };
const HOUR = 3600 * 1000;

// Returns a PathFix in memory with spot T failed at the given times.
function fixes(times = [], saved = {}) {
  const pathFix = new PathFix({ load: () => saved,
    save: (data) => Object.assign(saved, structuredClone(data)) });
  for (const at of times) {
    pathFix.report({ target: T, from: FROM, by: "Qwen" }, at);
  }
  return pathFix;
}

test("a spot is looked at after two failures within a day", () => {
  assert.equal(fixes([1]).next({}, 2), null);
  assert.equal(fixes([1, 24 * HOUR + 1]).next({}, 24 * HOUR + 2), null);
  const pathFix = fixes([1, 2]);
  assert.deepEqual(pathFix.next({}, 3).target, T);
  assert.equal(pathFix.next({}, 25 * HOUR), null);
  for (const at of [3, 4, 5]) {
    pathFix.report({ target: FROM, from: T, by: "Mistral" }, at);
  }
  assert.deepEqual(pathFix.next({}, 6).target, { x: 0, y: 69, z: 0 });
});

test("the mayor gets what the adviser could not solve", () => {
  const pathFix = fixes([1, 2]);
  assert.equal(pathFix.next({ mayor: true }, 3), null);
  assert.ok(pathFix.next({ mayor: true, adviser: false }, 3));
  const spot = pathFix.next({}, 3);
  pathFix.settle(spot, { ok: false, cause: "a wall", by: "Glimmer" });
  assert.equal(pathFix.next({}, 3), null);
  assert.equal(pathFix.next({ mayor: true }, 3), spot);
  assert.deepEqual(pathFix.at(T), {});
  pathFix.settle(spot, { ok: false, cause: "a wall", mayor: true });
  assert.deepEqual(pathFix.at(T), { hop: true });
  assert.deepEqual(pathFix.unsolved(), ["10 69 20: a wall"]);
});

test("a fix that does not last is made anew, then given up", () => {
  const saved = {}, pathFix = fixes([1, 2], saved);
  for (let fix = 1; fix <= MAX_FIXES; fix++) {
    pathFix.settle(pathFix.next({}, 3),
      { ok: true, cause: "", detour: { x: 11, y: 69, z: 20 } });
    assert.deepEqual(new PathFix({ load: () => saved }).at(T).detour,
      { x: 11, y: 69, z: 20 }, "kept over a restart");
    assert.equal(pathFix.spots["10,69,20"].times.length, 1,
      "failures from before the fix are forgotten");
    pathFix.report({ target: T, from: FROM, by: "Qwen" }, 3);
  }
  assert.deepEqual(pathFix.at(T, 4), { hop: true });
});

test("a given up spot is tried again later, a lasting fix counts anew",
  () => {
    const pathFix = fixes([1, 2]), [spot] = Object.values(pathFix.spots);
    pathFix.settle(spot, { ok: false, mayor: true, cause: "a wall" }, 10);
    const held = structuredClone(spot);
    assert.deepEqual(pathFix.at(T, 10 + RETRY_MS), { hop: true });
    assert.deepEqual(pathFix.at(T, 11 + RETRY_MS), {});
    Object.assign(spot, structuredClone(held));
    assert.equal(pathFix.unsolved(10 + RETRY_MS).length, 1);
    assert.deepEqual(pathFix.unsolved(11 + RETRY_MS), []);
    Object.assign(spot, structuredClone(held));
    pathFix.report({ target: T, from: FROM, by: "" }, 11 + RETRY_MS);
    assert.deepEqual([spot.state, spot.times], ["open", [11 + RETRY_MS]]);
    for (const [later, state] of [[1, "open"], [0, "hop"]]) {
      Object.assign(spot, { state: "fixed", fixes: MAX_FIXES,
        settledAt: 10 });
      pathFix.report({ target: T, from: FROM, by: "" },
        10 + RETRY_MS + later);
      assert.equal(spot.state, state);
    }
  });

test("only the spots that failed last are kept", () => {
  const pathFix = fixes();
  for (let i = 0; i <= KEEP; i++) {
    pathFix.report({ target: { x: i, y: 0, z: 0 }, from: T, by: "" }, i);
  }
  assert.equal(Object.keys(pathFix.spots).length, KEEP);
  assert.equal(pathFix.spots["0,0,0"], undefined);
  // one that is tried again has no failures: it goes first
  pathFix.spots["5,0,0"].times = [];
  for (const x of [KEEP + 1, KEEP + 2]) {
    pathFix.report({ target: { x, y: 0, z: 0 }, from: T, by: "" }, x);
  }
  assert.equal(pathFix.spots["5,0,0"], undefined);
  assert.equal(pathFix.spots["1,0,0"], undefined);
  assert.ok(pathFix.spots["2,0,0"]);
});

// a street of one cell on each side of T, and one too near and too far
const CELLS = new Map([[15, 20], [17, 20], [4, 20], [12, 20], [19, 30]]
  .map(([x, z]) => [`${x},${z}`, 69]));
const routes = { hasGrid: () => true, grid: { y: [69] }, idx: () => 0,
  walkable: (x, z) => CELLS.has(`${x},${z}`),
  nearestWalkable: () => ({ x: 9, z: 20 }) };

test("a spot is approached from the nearest street on each side", () => {
  assert.deepEqual(approaches(routes, T),
    [{ x: 15, y: 69, z: 20 }, { x: 4, y: 69, z: 20 }]);
});

// Returns an NPC for which only the places in open ("x z") can be reached,
// with pathFix in the town.
function npc(open, pathFix, work = []) {
  sent = [];
  setGlobalContext({ pathFix, routes, behaviors: {},
    team: { addWork: (entry) => work.push(entry), blockAt: () => null } });
  return { ...pathRepairMethods, name: "Glimmer", cfg: { llm: {} },
    settle: async () => {}, openDoorsToward: async () => {},
    bot: { entity: { position: new Vec3(0.5, 69, 0.5) },
      pathfinder: { setGoal: () => {} } },
    standableAt: (x, z, y) => ({ x: x + 0.5, y, z: z + 0.5 }),
    tryGoto: async ({ x, z }) =>
      open.includes(`${Math.floor(x)} ${Math.floor(z)}`) };
}
const recent = () => fixes([Date.now() - 2, Date.now() - 1]);

test("the adviser finds a detour beside a spot, and no way in", async () => {
  const pathFix = recent(), work = [];
  await npc(["11 20"], pathFix, work).fixPath({});
  assert.deepEqual(pathFix.at(T).detour, { x: 11, y: 69, z: 20 });
  assert.equal(pathFix.at(T).via, undefined);
  assert.equal(work[0].status, "done");
  assert.match(work[0].label, /fixed \(A wall is in the way\.\)/);
  assert.equal(sent[0], "tp Glimmer 15.5 69 20.5");
});

test("a spot reached again keeps the way in, not a detour", async () => {
  const pathFix = recent();
  await npc(["10 20"], pathFix).fixPath({});
  assert.equal(pathFix.wayOut(FROM), null);
  assert.equal(pathFix.at(T).detour, undefined);
  assert.ok(pathFix.at(T).fixedAt);
  // the approach the walk went from is kept, as a way in
  assert.deepEqual(pathFix.at(T).via, { x: 15, y: 69, z: 20 });
  assert.equal(pathFix.next(), null);
});

test("the cell a walk to a spot succeeded from is kept until it fails", () => {
  const pathFix = fixes([1, 2]);
  pathFix.settle(pathFix.next({}, 3), { ok: true, cause: "",
    via: { x: 15, y: 69, z: 20 } });
  assert.deepEqual(pathFix.at(T).via, { x: 15, y: 69, z: 20 });
  pathFix.report({ target: T, from: FROM, by: "Qwen" }, 4);
  pathFix.settle(pathFix.spots["10,69,20"], { ok: true });
  assert.equal(pathFix.at(T).via, undefined, "dropped when it fails");
});

test("a walk leaves a trap, goes by the way in, looks around", async () => {
  const pathFix = fixes([1, 2]), did = [];
  const spot = pathFix.next({}, 3);
  const walk = async (open, tweak = {}) => {
    pathFix.settle(spot, { ok: true, via: { x: 15, y: 69, z: 20 } });
    const bot = npc(open, pathFix), { tryGoto } = bot;
    did.length = 0;
    Object.assign(bot, { reachSmart: wayfindingMethods.reachSmart,
      reachSmartInner: async () => { did.push("look"); return true; },
      openDoorsToward: async ({ x }) => did.push(`doors ${x}`),
      tryGoto: async (to) => {
        did.push(`walk ${to.x}`);
        if (tweak.cancelOnWay) bot.cancel = true;
        return tryGoto(to);
      } }, tweak);
    return [await bot.reachSmart(T), ...did];
  };
  const toStone = ["doors 15.5", "walk 15.5"];
  assert.deepEqual(await walk(["15 20", "10 20"]),
    [true, ...toStone, "doors 10", "walk 10"]);
  assert.deepEqual(await walk(["15 20"]),
    [true, ...toStone, "doors 10", "walk 10", "look"]);
  assert.deepEqual(await walk(["10 20"]), [true, ...toStone, "look"]);
  assert.deepEqual(await walk(["15 20"], { cancelOnWay: true }),
    [true, ...toStone, "look"]);
  assert.deepEqual(await walk([], { cancel: true }), [true, "look"]);
  assert.deepEqual(await walk([], { bot: {} }), [true, "look"]);
  // out of a trap first: from there the plain walk may do
  pathFix.wayOut = () => T;
  assert.deepEqual(await walk(["10 20"], {
    standOn: async () => did.push("out") }), [true, "out", "walk 10"]);
});

test("the mayor looks farther around, at the five nearest places",
  async () => {
    // T + 5 is beyond the adviser's reach
    const far = "15 20", pathFix = recent(), bot = npc([far], pathFix);
    bot.standableAt = (x, z, y) => (z === 20 && x > 12
      ? { x: x + 0.5, y, z: z + 0.5 } : null);
    await bot.fixPath({});
    assert.equal(pathFix.spots["10,69,20"].state, "mayor");
    await bot.fixPath({ mayor: true });
    assert.deepEqual(pathFix.at(T).detour, { x: 15, y: 69, z: 20 });
    bot.standableAt = (x, z, y) => ({ x: x + 0.5, y, z: z + 0.5 });
    assert.equal(bot.besides(T, 3).length, 5);
  });

test("a spot with no street near it says so", async () => {
  const pathFix = recent(), work = [], bot = npc(["10 20"], pathFix, work);
  model = async () => "";
  setGlobalContext({ pathFix, routes: { hasGrid: () => false },
    team: { addWork: (entry) => work.push(entry), blockAt: () => null } });
  await bot.fixPath({});
  assert.match(work[0].label, /no street is near it/);
});

test("a walk that began far off is not walked again", async () => {
  const pathFix = fixes(), stood = [], now = Date.now();
  for (const at of [now - 2, now - 1]) {
    pathFix.report({ target: T, from: { x: 43, y: 69, z: 20 }, by: "" }, at);
  }
  const bot = npc(["10 20"], pathFix);
  bot.standOn = async ({ x }) => { stood.push(x); };
  await bot.fixPath({});
  assert.deepEqual(stood, [15]);
});

test("a place with no way out is left by the street that leads on",
  async () => {
    const pathFix = recent(), bot = npc([], pathFix);
    let at = null;
    bot.standOn = async ({ x }) => { at = Math.floor(x); };
    bot.tryGoto = async ({ x }) => at === 15 && Math.floor(x) === 10;
    // another NPC fails there, from elsewhere, during the look
    bot.causeOf = async () => {
      pathFix.report({ target: T, from: { x: 90, y: 69, z: 90 }, by: "" });
      return "";
    };
    await bot.fixPath({});
    assert.equal(pathFix.at(T).detour, undefined);
    assert.deepEqual(pathFix.wayOut({ x: 1.2, y: 69, z: -0.5 }),
      { x: 15, y: 69, z: 20 });
    assert.equal(pathFix.wayOut({ x: 2.1, y: 69, z: 0 }), null);
    at = null;
    bot.reachSmart = wayfindingMethods.reachSmart;
    bot.reachSmartInner = async () => assert.fail("no search needed");
    assert.equal(await bot.reachSmart(T), true);
    pathFix.report({ target: T, from: FROM, by: "Qwen" });
    assert.equal(pathFix.wayOut(FROM), null, "it failed again");
  });

test("what nobody can reach goes to the mayor, then is hopped", async () => {
  const pathFix = recent(), work = [];
  model = async () => { throw new Error("down"); };
  await npc([], pathFix, work).fixPath({});
  assert.equal(work[0].status, "failed");
  assert.match(work[0].label, /mayor looks next \(neither it nor a place/);
  await npc([], pathFix, work).fixPath({ mayor: true });
  assert.deepEqual(pathFix.at(T), { hop: true });
  assert.equal(await npc([], pathFix).fixPath({}), "no path problems");
});

test("a cancelled look leaves the spot for later", async () => {
  const pathFix = recent(), bot = npc([], pathFix);
  bot.cancel = true;
  assert.equal(await bot.fixPath({}), "cancelled");
  assert.ok(pathFix.next());
});

test("a stuck NPC is put near its goal, twice, and the spot noted",
  async () => {
    const pathFix = fixes(), work = [], bot = npc([], pathFix, work);
    for (const goal of [T, { entity: { position: T } }]) {
      assert.equal(await bot.helpAlong(goal), true);
      assert.equal(sent.at(-1), "tp Glimmer 9.5 69 20.5");
    }
    assert.equal(await bot.helpAlong(T), false, "the third goes home");
    assert.equal(await bot.helpAlong(T, Date.now() + 300001), true);
    assert.equal(pathFix.next().times.length, 4);
    assert.equal(work.length, 3);
    assert.equal(await bot.helpAlong({}), false);
    setGlobalContext({ pathFix, routes: { ...routes,
      nearestWalkable: () => null } });
    bot._helped = [];
    assert.equal(await bot.helpAlong(T), false, "no street near");
  });

test("a stuck NPC is helped before it is sent home", async () => {
  for (const helped of [true, false]) {
    const home = [], at = new Vec3(0.5, 69, 0.5);
    setGlobalContext({ behaviors: {} });
    await movementMethods.rescueTick.call({ _noPathAt: Date.now(),
      _progress: { pos: at, at: Date.now() - 100000 },
      helpAlong: async () => helped,
      rescueHome: async (reason) => home.push(reason),
      bot: { entity: { position: at }, blockAt: () => null, on: () => {},
        _rescueEvents: true, pathfinder: { goal: {} } } });
    assert.equal(home.length, helped ? 0 : 1);
  }
});

test("a failed search is noted; a fixed or given up spot needs none",
  async () => {
    const pathFix = fixes(), bot = npc(["11 20"], pathFix);
    let searches = 0;
    Object.assign(bot, { reachSmart: wayfindingMethods.reachSmart,
      reachSmartInner: async () => { searches++; return false; } });
    assert.equal(await bot.reachSmart(T), false);
    assert.equal(pathFix.spots["10,69,20"].times.length, 1);
    const spot = pathFix.spots["10,69,20"];
    pathFix.settle(spot, { ok: true, detour: { x: 11, y: 69, z: 20 } });
    assert.equal(await bot.reachSmart(T, { passing: true }), true);
    assert.equal(await bot.reachSmart(T), false, "it is not there yet");
    assert.equal(pathFix.at(T).detour.x, 11, "but the detour is good");
    const there = npc(["11 20", "10 20"], pathFix);
    there.reachSmart = wayfindingMethods.reachSmart;
    assert.equal(await there.reachSmart(T), true, "by the detour");
    const lost = npc([], pathFix);
    Object.assign(lost, { reachSmart: wayfindingMethods.reachSmart,
      cancel: true });
    assert.equal(await lost.reachSmart(T), false);
    lost.cancel = false;
    lost.tryGoto = async () => { lost.bot.entity = null; return false; };
    assert.equal(await lost.reachSmart(T), false);
    assert.equal(pathFix.at(T).detour.x, 11, "stopped or gone: no failure");
    pathFix.settle(spot, { ok: false, mayor: true });
    assert.equal(await bot.reachSmart(T), false);
    assert.equal(searches, 1);
  });

test("a stopped walk is no failure, and a fix ends a dead end", async () => {
  const pathFix = fixes(), bot = npc([], pathFix);
  let searches = 0;
  Object.assign(bot, { reachSmart: wayfindingMethods.reachSmart,
    cancel: true,
    reachSmartInner: async () => { searches++; return false; } });
  await bot.reachSmart(T);
  assert.deepEqual(pathFix.spots, {});
  bot.cancel = false;
  for (let walk = 0; walk < 3; walk++) await bot.reachSmart(T);
  assert.equal(searches, 2, "the first, stopped, and one more");
  pathFix.settle(pathFix.spots["10,69,20"], { ok: true },
    Date.now() + 1000);
  await bot.reachSmart(T);
  assert.equal(searches, 3);
});

test("a detour that fails on a walk is withdrawn from its spot",
  async () => {
    const pathFix = fixes([1, 2]);
    const spot = pathFix.spots["10,69,20"];
    pathFix.settle(spot, { ok: true, detour: { x: 11, y: 69, z: 20 } });
    const bot = Object.assign(npc([], pathFix), { cancel: false,
      walkIndoors: async () => null, goTo: async () => {},
      reachSmart: wayfindingMethods.reachSmart,
      reachSmartInner: async () => false });
    setGlobalContext({ pathFix, behaviors: { walking: {
      teleportBeyond: 500 } }, team: {}, routes: { hasGrid: () => true,
      plan: () => ({ waypoints: [T], cells: [] }) } });
    bot.bot.pathfinder.goto = async () => { throw new Error("no path"); };
    await movementMethods.walkRouteInner.call(bot, T, { noPaths: true });
    assert.equal(spot.state, "open");
    assert.equal(spot.detour, undefined);
    assert.deepEqual(Object.keys(pathFix.spots), ["10,69,20"]);
    assert.equal(spot.times.length, 1, "noted once");
  });

test("in a trap an NPC gets out first, then uses the detour", async () => {
  const pathFix = fixes([1, 2]);
  const trap = { x: 0, y: 69, z: 0 }, street = { x: 15, y: 69, z: 20 };
  pathFix.settle(pathFix.spots["10,69,20"],
    { ok: true, detour: { x: 11, y: 69, z: 20 } });
  pathFix.report({ target: FROM, from: trap, by: "" });
  pathFix.settle(pathFix.spots["0,69,0"],
    { ok: true, exit: { from: trap, to: street } });
  const bot = npc([], pathFix);
  const tried = [];
  let out = false, searches = 0;
  Object.assign(bot, { reachSmart: wayfindingMethods.reachSmart,
    standOn: async () => { out = true; },
    tryGoto: async ({ x }) => {
      tried.push(Math.floor(x));
      return out && Math.floor(x) === 11;
    },
    reachSmartInner: async () => { searches++; return true; } });
  assert.equal(await bot.reachSmart(T, { passing: true }), true);
  assert.deepEqual(tried, [11], "not the spot itself");
  assert.equal(pathFix.at(T).detour.x, 11);
  // the way out alone does not reach every target: it searches on
  assert.equal(await bot.reachSmart({ x: 50, y: 69, z: 50 }), true);
  assert.equal(searches, 1);
});

test("a walk goes by the detour, and hops past a given up spot",
  async () => {
    for (const ok of [true, false]) {
      const pathFix = fixes([1, 2]), went = [];
      const bot = Object.assign(npc([], pathFix), { cancel: false,
        walkIndoors: async () => null, goTo: async () => {},
        standOn: async (cell) => went.push(["hop", cell.x]) });
      pathFix.settle(pathFix.spots["10,69,20"], { ok, mayor: true,
        cause: "", detour: ok ? { x: 11, y: 69, z: 20 } : undefined });
      setGlobalContext({ pathFix, behaviors: { walking: {
        teleportBeyond: 500 } }, team: {}, routes: { hasGrid: () => true,
        plan: () => ({ waypoints: [T], cells: [] }) } });
      bot.bot.pathfinder.goto = async (goal) => went.push(["walk", goal.x]);
      await movementMethods.walkRouteInner.call(bot, T, { noPaths: true });
      assert.deepEqual(went, [ok ? ["walk", 11] : ["hop", 10]]);
    }
  });

test("no hop when only the way to the detour needed a second try",
  async () => {
    const pathFix = fixes([1, 2]);
    pathFix.settle(pathFix.spots["10,69,20"],
      { ok: true, detour: { x: 11, y: 69, z: 20 } });
    const bot = Object.assign(npc(["11 20"], pathFix), { cancel: false,
      walkIndoors: async () => null, goTo: async () => {},
      reachSmart: wayfindingMethods.reachSmart });
    setGlobalContext({ pathFix, behaviors: { walking: {
      teleportBeyond: 500 } }, team: {}, routes: { hasGrid: () => true,
      plan: () => ({ waypoints: [T], cells: [] }) } });
    bot.bot.pathfinder.goto = async () => { throw new Error("no path"); };
    await movementMethods.walkRouteInner.call(bot, T, { noPaths: true });
    assert.deepEqual(sent, []);
  });
