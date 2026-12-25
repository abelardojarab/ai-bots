// Who does which duty: the exact assignment, and what the scheduler
// weighs in it.
const test = require("node:test"), assert = require("node:assert/strict");
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none, writeJSON() {} } };
const { assign } = require("../lib/assign");
const { Scheduler } = require("../lib/scheduler");

test("all jobs together cost the least", () => {
  // the first worker is the best for both; the second is hopeless at one
  assert.deepEqual(assign([[1, 2], [2, 90]]), [1, 0]);
  assert.deepEqual(assign([[1, 90], [2, 3]]), [0, 1]);
  assert.deepEqual(assign([[5, 4, 9]]), [1]);
  assert.deepEqual(assign([[-5], [-90]]), [0, null], "earlier ones first");
  assert.deepEqual(assign([[5, 5]]), [0], "the first of two equals");
  assert.deepEqual(assign([[], []]), [null, null]);
  assert.deepEqual(assign([]), []);
});

test("the assignment is as good as trying every one", () => {
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) % 100;
  for (let round = 0; round < 200; round++) {
    const costs = Array.from({ length: 4 }, () =>
      Array.from({ length: 5 }, random));
    const total = (who) => who.reduce((sum, worker, job) =>
      sum + costs[job][worker], 0);
    let least = Infinity;
    const all = (who) => {
      if (who.length === 4) least = Math.min(least, total(who));
      else for (let worker = 0; worker < 5; worker++) {
        if (!who.includes(worker)) all([...who, worker]);
      }
    };
    all([]);
    const who = assign(costs);
    assert.equal(new Set(who).size, 4);
    assert.equal(total(who), least);
  }
});

// Returns who starts which duty, "key: name".
function share(duties, positions, last = {}) {
  const started = [], team = { schedule: last,
    members: new Map(["Qwen", "Mistral", "Glimmer"]
      .map((name) => [name, {}])) };
  const scheduler = new Scheduler({ team, findPlace: (name) =>
    (name === "farm" ? ["farm", { x: 0, z: -30 }] : null), behaviors: {
    restaurant: { door: { x: 100, z: 0 } }, animalPens: { x: 200, z: 0 } } });
  const npcs = Object.entries(positions).map(([name, x]) => ({ name,
    bot: { entity: { position: Array.isArray(x)
      ? { x: x[0], z: x[1] } : { x, z: -30 } } } }));
  scheduler.shareOut(duties.map((duty) => (typeof duty === "string"
    ? { key: duty } : duty)), npcs, ({ key }, { name }) =>
    started.push(`${key}: ${name}`));
  return started;
}

test("duties go to the NPCs that are near them", () => {
  assert.deepEqual(share(["farm", "kitchen", "animals"],
    { Qwen: 190, Mistral: 90, Glimmer: 5 }),
  ["farm: Glimmer", "kitchen: Mistral", "animals: Qwen"]);
  assert.deepEqual(share(["penPatrol"], { Qwen: 0, Mistral: 150 }),
    ["penPatrol: Mistral"]);
  assert.deepEqual(share(["kitchen"], { Qwen: 0, Mistral: 90 }),
    ["kitchen: Mistral"]);
  assert.deepEqual(share(["farm", "kitchen"], { Qwen: 100 }),
    ["farm: Qwen"]);
  assert.deepEqual(share(["farm"], {}), []);
});

test("duties alternate, but a favourite one is kept", () => {
  const last = {}, positions = { Qwen: 10, Mistral: 90 };
  assert.deepEqual([1, 2, 3].flatMap(() => share(["farm"], positions,
    last)), ["farm: Qwen", "farm: Mistral", "farm: Qwen"]);
  const garden = { key: "garden", prefer: "Mistral" };
  assert.deepEqual([1, 2].flatMap(() => share([garden], positions, last)),
    ["garden: Mistral", "garden: Mistral"]);
  assert.deepEqual(share([{ key: "farm", prefer: "Mistral" }],
    { Qwen: 0, Mistral: 160 }), ["farm: Qwen"], "too far away");
  const away = { Qwen: 0, Glimmer: 10 };
  const plough = { key: "farm", prefer: "Mistral" };
  assert.deepEqual([1, 2].flatMap(() => share([plough], away, last)),
    ["farm: Glimmer", "farm: Qwen"], "the favourite's helpers alternate");
  assert.deepEqual(share(["farm"], { Qwen: 0, Mistral: 201 },
    { "farm:last": "Qwen" }), ["farm: Qwen"], "too far to alternate");
});

test("the way there counts in both directions", () => {
  assert.deepEqual(share(["farm"], { Qwen: [0, 30], Mistral: [0, -40] }),
    ["farm: Mistral"]);
});

test("NPCs take turns at a duty all over the town", () => {
  const last = {}, positions = { Qwen: 0, Mistral: 0, Glimmer: 0 };
  assert.deepEqual([1, 2, 3, 4].flatMap(() => share(["remap"], positions,
    last)), ["remap: Qwen", "remap: Mistral", "remap: Glimmer",
    "remap: Qwen"]);
});

test("a farm that is not on the list has no place", () => {
  const scheduler = new Scheduler({ findPlace: () => null, behaviors: {} });
  assert.equal(scheduler.placeOf("farm"), null);
});

test("a duty that is somebody's waits for them, others do not", () => {
  const calls = [], marked = [], busy = new Set();
  const npc = (name, paid) => ({ name, paid, bot: { entity: { position:
    { x: 0, z: 0 } } }, enqueue: (task) => {
    calls.push([name, task]);
    busy.add(name);
  } });
  const mayor = npc("Gemini", true), qwen = npc("Qwen"), all = [mayor, qwen];
  const scheduler = new Scheduler({ behaviors: {}, findPlace: () => null,
    team: { schedule: {}, members: new Map(all.map((member) =>
        [member.name, member])),
      mark: (key) => marked.push(key) } });
  const run = (...duties) => {
    calls.length = 0;
    busy.clear();
    scheduler.dispatch(duties, () => all.filter(({ name }) =>
      !busy.has(name)), ({ paid }) => !paid);
    return calls.map(([name, { dutyKey }]) => `${dutyKey}: ${name}`);
  };
  const remap = { key: "remap", task: { type: "remap" } };
  let after = 0;
  assert.deepEqual(run({ key: "away", who: undefined }, { ...remap,
    after: () => { after++; } }), ["remap: Qwen"]);
  assert.deepEqual(calls, [["Qwen", { type: "remap", duty: true,
    dutyKey: "remap" }]]);
  assert.deepEqual([marked, after], [["remap"], 1]);
  assert.deepEqual(run({ key: "review", who: mayor, paidOk: true },
    { key: "kindness", who: qwen }, remap),
  ["review: Gemini", "kindness: Qwen"], "one duty each");
  assert.deepEqual(run({ key: "kindness", who: mayor }), [], "paid");
  assert.deepEqual(run({ key: "kindness", who: qwen }, { key: "visit",
    who: qwen }), ["kindness: Qwen"], "busy by then");
});
