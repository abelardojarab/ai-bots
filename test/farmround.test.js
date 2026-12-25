// Who writes the work-log entry of a farm round (farmCare()).
const test = require("node:test");
const assert = require("node:assert/strict");
const { TownContext, setGlobalContext } = require("../lib/context");
const { activitiesMethods } = require("../lib/npc/activities");
const { EXTRA } = require("../lib/npc/actions");

test("a farm round adds a work-log entry, but not for a farm task, which "
  + "has its own", async () => {
  const work = [], nothing = async () => {};
  setGlobalContext(new TownContext({ findPlace: () => null,
    inventory: { refresh: nothing },
    team: { addWork: (entry) => work.push(entry) } }));
  // cancel: the beds are left alone, so the round needs no server
  const npc = { ...activitiesMethods, name: "Mistral", cancel: true,
    walkRoute: nothing, settle: nothing, hold: nothing, say: nothing };
  assert.match(await EXTRA.farm.call(npc), /^Farm care complete: 0 crops/);
  assert.equal(work.length, 0);
  const summary = await npc.farmCare();
  assert.deepEqual(work.map(({ by, type, label, status }) =>
    [by, type, label, status]), [["Mistral", "farm", summary, "done"]]);
});
