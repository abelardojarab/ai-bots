// What the mayor's review() asks its model: a stub of lib/core.js (it
// needs the live secrets) records the prompt and fails.
const test = require("node:test"), assert = require("node:assert/strict");
const asked = [];
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, fallback) => fallback,
  chatLLM: async (_, system, user) => {
    asked.push({ system, user }); throw new Error("stub"); } } };
const { setGlobalContext } = require("../lib/context");
const { dialogueMethods } = require("../lib/npc/dialogue");
// Returns the prompt of a review of an empty town with town's parts.
async function prompt(town = {}) {
  asked.length = 0;
  setGlobalContext({ behaviors: {}, dayTime: async () => "noon",
    team: { online: () => [], humans: () => [], recentWork: () => "",
      work: { entries: [] } },
    todo: { data: { items: [] }, text: () => "" },
    inventory: { summary: () => "" }, news: { historyText: () => "" },
    allPlaces: () => ({}), works: { data: { projects: [] } },
    villagers: { list: () => [] }, playerBuilds: { recent: () => [] },
    ...town });
  await dialogueMethods.review.call({ name: "Gemini", cfg: { llm: {} } }, {});
  assert.equal(asked.length, 1);
  return asked[0];
}

test("review() has the players' 3 newest builds and a rule, if any",
  async () => {
    const some = await prompt({ playerBuilds: { 
      recent: (count) => [`p1 built a path 1x2x${count}`] } });
    assert.match(some.user, /"playerBuilds":\["p1 built a path 1x2x3"\]/);
    assert.match(some.system, /- PLAYERS' TASTE: "playerBuilds" are/);
    assert.doesNotMatch(Object.values(await prompt()).join(), /playerBuilds/);
  });

test("review() asks to automate first, with the town's machines and gaps",
  async () => {
    const farm = { type: "farm", status: "done", started: Date.now() };
    const { system, user } = await prompt({
      team: { online: () => [], humans: () => [], recentWork: () => "",
        work: { entries: Array(5).fill(farm) } },
      allPlaces: () => ({ "cuisine auto-smokers": {} }),
      works: { data: { projects: [{ label: "golem farm", status: "done" }] } },
      villagers: { list: () => [{ profession: "farmer" }] } });
    assert.match(system, /AUTOMATION FIRST[^]*at most one automation project/);
    assert.match(system, /also when it is inside the walls or yours/);
    assert.match(user, /\(golem farm\); auto smelter \(cuisine auto-smokers/);
    assert.match(user, /"automationGaps":\["bots did \\"farm\\" by hand 5 /);
    assert.match(user, /"1 villager farmers but no auto crop farm for them"/);
  });

test("review() lists the machine designs of the config, if any", async () => {
  const plans = [{ name: "auto smelter", what: "hoppers", needs: "chests" }];
  const { system, user } = await prompt({
    behaviors: { automationPlans: { plans } } });
  assert.match(system, /AUTOMATION DESIGNS: when one of "automationPlans"/);
  assert.match(user, /"automationPlans":\["auto smelter: hoppers \(needs che/);
  for (const behaviors of [{}, { automationPlans: {} }]) {
    assert.match((await prompt({ behaviors })).user, /"automationPlans":\[\]/);
  }
});
