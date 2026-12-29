// What a farm round says, logs and rests.
const test = require("node:test");
const assert = require("node:assert/strict");
// stubbed before the requires: activities.js binds rcon when it loads
require("../lib/core").rcon = async () => "";
const { TownContext, setGlobalContext } = require("../lib/context");
const { activitiesMethods } = require("../lib/npc/activities");
const { EXTRA, actionMethods } = require("../lib/npc/actions");

// Returns a stub npc with what it says and logs, and installs its global
// context. kind names the work every bed needs, as the summary words it;
// any other kind leaves the beds with nothing to do.
const farm = (kind) => {
  const said = [], work = [], nothing = async () => {};
  const block = (name, age) => ({ name, getProperties: () => ({ age }) });
  const crop = { planted: block("air"), fertilized: block("wheat", 0),
    harvested: block("wheat", 7) }[kind] ?? block("stone");
  const soil = block(kind === "re-tilled" ? "dirt" : "farmland");
  setGlobalContext(new TownContext({ findPlace: () => null,
    inventory: { refresh: nothing },
    team: { addWork: (entry) => work.push(entry),
      blockAt: (x, y) => y === 68 ? soil : crop } }));
  const npc = { ...activitiesMethods, name: "Mistral", bot: { swingArm() {} },
    walkRoute: nothing, settle: nothing, hold: nothing,
    say: (message) => said.push(message) };
  return { npc, said, work };
};

test("each kind of farm work is announced, and logged once", async () => {
  for (const kind of ["harvested", "fertilized", "planted", "re-tilled"]) {
    const { npc, said, work } = farm(kind);
    const summary = await npc.farmCare();
    assert.match(summary, /^Farm care complete: /);
    assert.match(summary, new RegExp(`\\b[1-9]\\d* [a-z ]*${kind}`));
    assert.deepEqual([said, work.map(({ by, type, label, status }) =>
      [by, type, label, status])],
      [[summary], [["Mistral", "farm", summary, "done"]]], kind);
    // a farm task has its own work-log entry
    assert.equal(await EXTRA.farm.call(npc), summary);
    assert.deepEqual([said, work.length], [[summary, summary], 1], kind);
  }
});

test("an empty round says and logs nothing", async () => {
  const { npc, said, work } = farm("none");
  assert.equal(await npc.farmCare(), "nothing to do (0 harvested, "
    + "0 fertilized, 0 planted, 0 re-tilled)");
  assert.deepEqual([said, work], [[], []]);
});

test("a farm duty that finds nothing to do rests an extra hour", async () => {
  const nothing = async () => {};
  const team = { schedule: {}, snapshot: { players: {} }, persist() {},
    addWork: () => 1, updateWork() {},
    blockAt: () => ({ name: "water" }) }; // every bed is left alone
  setGlobalContext(new TownContext({ findPlace: () => null,
    inventory: { refresh: nothing }, team }));
  const npc = { ...activitiesMethods, ...actionMethods, name: "Mistral",
    bot: {}, walkRoute: nothing, settle: nothing, hold: nothing,
    say: nothing };
  const before = Date.now();
  await npc.runTask({ type: "farm", dutyKey: "farm" });
  assert.ok(team.schedule.farm >= before + 60 * 60000);
});
