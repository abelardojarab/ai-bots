const test = require("node:test");
const assert = require("node:assert/strict");
const { Scheduler, machineCheckMinutes } = require("../lib/scheduler");
const machines = require("../lib/machines");
function town() { const todos = [], work = [];
  return { todos, work, D: { todo: {
    add: (text, by, options) => todos.push({ text, by, ...options }),
    open: () => todos.filter((item) => item.open !== false) },
    team: { work: { entries: work },
      addWork: (entry) => (work.push(entry), work.length) } } };
}
function stubCheckAll(t) { const original = machines.checkAll;
  t.after(() => { machines.checkAll = original; });
  return (outcome) => { machines.checkAll = async () =>
    typeof outcome === "function" ? outcome() : outcome; }; }
function captureLog(t) { const lines = [], original = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  t.after(() => { console.log = original; }); return lines; }
const NORTH = { name: "north gate", lastTest: { notes: "bulb dark" } };
const ONE = { checked: 1, failures: [NORTH] };
const ENTRY = (name, type, status) => ({ type,
  label: `${name} failed its check`, status });
test("files one item per failure, with notes when present, and logs names",
  async (t) => {
  const { D, todos, work } = town(), lines = captureLog(t);
  stubCheckAll(t)({ checked: 3, failures: [NORTH,
    { name: "lamp grid", lastTest: {} }, { name: "no notes" }] });
  await new Scheduler(D).machineCheck();
  assert.match(lines.join("\n"),
    /3 checked, 3 failed: north gate, lamp grid, no notes/);
  assert.deepEqual(todos.map((item) => item.text),
    ["fix north gate: bulb dark", "fix lamp grid", "fix no notes"]);
  assert.deepEqual(work.map((entry) => entry.label),
    ["north gate failed its check", "lamp grid failed its check",
     "no notes failed its check"]);
  assert.ok(todos.every((item) => item.by === "machines" &&
    item.assignee === "Glimmer") && work.every((entry) =>
    entry.by === "machines" && entry.type === "machine" &&
    entry.status === "open"));
});
test("adds nothing and logs none when every check passes", async (t) => {
  const { D, todos, work } = town(), lines = captureLog(t);
  stubCheckAll(t)({ checked: 21, failures: [] });
  await new Scheduler(D).machineCheck();
  assert.deepEqual([todos, work], [[], []]);
  assert.match(lines.join("\n"), /21 checked, 0 failed: none/);
});
test("files only what is not already open", async (t) => {
  const setCheckAll = stubCheckAll(t);
  const cases = [ // [seed, outcome, todos, work]: "north gate 2" is not one.
    [({ D, work }) => { D.todo.add("fix north gate 2: bulb", "machines", {});
       work.push(ENTRY("north gate 2", "machine", "open")); }, ONE, 2, 2],
    [({ D, work }) => { D.todo.add("fix north gate: bulb dark",
      "machines", {}); work.push(ENTRY("north gate", "machine", "open")); },
      ONE, 1, 1],
    [({ work }) => { work.push(ENTRY("north gate", "machine", "done"));
       work.push(ENTRY("north gate", "other", "open")); }, ONE, 1, 3],
    [() => {}, { checked: 2, failures: [{ name: "north gate" }, NORTH] }, 1, 1],
  ];
  for (const [seed, outcome, wantTodos, wantWork] of cases) {
    const state = town(); seed(state); setCheckAll(outcome);
    await new Scheduler(state.D).machineCheck();
    assert.deepEqual([state.todos.length, state.work.length],
      [wantTodos, wantWork]);
  }
});
test("logs the skip and files nothing when rconDown", async (t) => {
  const { D, todos, work } = town(), lines = captureLog(t);
  stubCheckAll(t)({ rconDown: true });
  await new Scheduler(D).machineCheck();
  assert.match(lines.join("\n"), /RCON not answering, check skipped/);
  assert.deepEqual([todos, work], [[], []]);
});
test("logs a checkAll failure and files nothing", async (t) => {
  const setCheckAll = stubCheckAll(t), lines = captureLog(t);
  for (const [outcome, logged] of [
    [new Error("rcon down"), /machine check failed: rcon down/],
    ["plain failure", /machine check failed: plain failure/],
    [null, /machine check failed: *$/]]) {
    const { D, todos, work } = town();
    setCheckAll(() => { throw outcome; }); lines.length = 0;
    await assert.doesNotReject(() => new Scheduler(D).machineCheck());
    assert.match(lines.join("\n"), logged);
    assert.deepEqual([todos, work], [[], []]);
  }
});
test("tick runs the check once when due, again after 6 hours or 60 set",
  async (t) => {
  const { D } = town();
  let now = 0, seen = false, checks = 0, minutes = null, last = -Infinity;
  D.team.online = () => [{}]; D.team.humans = () => [];
  D.team.due = (key, interval) => {
    if (key === "machineCheck") minutes = interval;
    if (seen) throw new Error("stop after machine check");
    if (key !== "machineCheck") return false; seen = true;
    return now - last >= interval * 60000; };
  D.team.mark = (key) => key === "machineCheck" && (last = now);
  Object.assign(D, { behaviors: { schedules: {} },
    nightWatch: { tick: async () => {} }, dayTime: async () => null,
    animals: { census: async () => {} },
    beds: { syncVillagers: () => {}, dailyBedCheck: async () => {} },
    villagers: { list: () => [] }, inventory: { refresh: async () => {} },
    structures: null, state: { houses: {} }, welcome: { note: () => {} } });
  const original = Scheduler.prototype.machineCheck;
  Scheduler.prototype.machineCheck = async () => { checks += 1;
    throw new Error("stop after machine check"); };
  t.after(() => { Scheduler.prototype.machineCheck = original; });
  const scheduler = new Scheduler(D);
  const tick = async () => { seen = false;
    await assert.rejects(() => scheduler.tick(),
      /stop after machine check/); };
  const step = async (hours) => { now += hours * 60 * 60000; await tick(); };
  await tick(); assert.equal(checks, 1); assert.equal(minutes, 360);
  await step(1); assert.equal(checks, 1, "not again before 6 hours");
  await step(6); assert.equal(checks, 2, "again after 6 hours");
  D.behaviors.schedules.machineCheckMinutes = 60;
  await step(1); assert.equal(checks, 3, "again after configured 60");
  assert.equal(minutes, 60);
});
test("machineCheckMinutes defaults to 360, takes positive numbers, "
  + "rejects the rest", () => {
  assert.deepEqual([{}, { machineCheckMinutes: null },
    { machineCheckMinutes: 60 }].map(machineCheckMinutes), [360, 360, 60]);
  for (const bad of [0, -1, NaN, Infinity, "360", true])
    assert.throws(() => machineCheckMinutes({ machineCheckMinutes: bad }),
      /finite number above 0/);
});
