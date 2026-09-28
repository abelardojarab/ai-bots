const test = require("node:test");
const assert = require("node:assert/strict");
const { Nation } = require("../lib/nation");

test("Nation - dashboard and goals from the town records", () => {
  const D = {
    behaviors: { nation: { name: "Wolf Ridge", motto: "Build, learn, howl", goals: [
      { key: "pop", label: "Population", metric: "villagers", target: 40 },
      { key: "beds", label: "A bed for everyone", metric: "beds", target: 2 },
    ] } },
    team: { work: { entries: [{ started: Date.now(), status: "done" }, { started: Date.now(), status: "blocked" }] }, humans: () => [] },
    villagers: { list: () => [{ profession: "farmer" }, { profession: "none" }] },
    beds: { data: { beds: [{}, {}] } },
    allPlaces: () => ({ plaza: {}, x: { source: "sign" } }),
    skills: () => ({ list: () => [1, 2, 3] }),
    todo: { data: { items: [{ status: "open" }] } },
    lessons: { data: { lessons: [{}] } },
  };
  const n = new Nation(D);
  const m = n.metrics();
  assert.equal(m.villagers, 2); assert.equal(m.working, 1); assert.equal(m.workDay, 1); assert.equal(m.failDay, 1);
  const gs = n.goals();
  assert.equal(gs[0].pct, 5); assert.equal(gs[1].done, true);
  assert.match(n.dashboard(), /Population: 2\/40/);
  assert.equal(n.nextGoal().key, "pop");
});
