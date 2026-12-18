const test = require("node:test");
const assert = require("node:assert/strict");
const { Lessons, DISTILL_AT } = require("../lib/lessons");

test("Lessons - add, dedupe, relevance and stats", async () => {
  const L = new Lessons(null, "mock");
  L.add({ type: "farm", text: "When the farm gate is closed, open it before harvesting instead of hopping the fence." });
  L.add({ type: "farm", text: "When the farm gate is closed, open it first before harvesting instead of hopping over the fence." });
  assert.equal(L.data.lessons.length, 1, "near-duplicate lessons merge");
  assert.equal(L.data.lessons[0].count, 2);
  L.add({ type: "goto", text: "When a door will not open, knock it and go around through the plaza." });
  const rel = L.relevant("farm harvest crops");
  assert.ok(rel.length >= 1 && /farm/.test(rel[0]), "type match ranks first");
  L.outcome("farm", true); L.outcome("farm", false);
  assert.match(L.statsText(), /farm: 1 ok \/ 1 failed/);
  // learn() without an LLM has no lesson to store (a generic one is noise in every prompt) but counts the failure
  const before = L.data.lessons.length;
  const l = await L.learn({ npc: null, type: "play", label: "rode the Wolf Slide", reason: "did not reach the pool" });
  assert.equal(l, null);
  assert.equal(L.data.lessons.length, before);
  assert.equal(L.data.stats.play.failed, 1);
});

test("Lessons - distill repeated lessons into skills", async () => {
  const L = new Lessons(null, "mock");
  for (let i = 0; i < DISTILL_AT; i++) L.add({ type: "build", text: "When a build site is not flat, level it first and then place the blueprint." });
  const written = [];
  const skills = { get: () => null, upsert: async (s) => { written.push(s); return s; } };
  const n = await L.distill(skills);
  assert.equal(n, 1);
  assert.equal(written[0].name, "lessons build");
  assert.ok(L.data.lessons[0].distilled);
  assert.equal(await L.distill(skills), 0, "not distilled twice");
});
