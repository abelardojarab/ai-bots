// What the mayor's review() asks its model: a stub of lib/core.js (it
// needs the live secrets) records the prompt, then answers reply or fails.
const test = require("node:test"), assert = require("node:assert/strict");
const asked = [];
let reply = null;
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, fallback) => fallback,
  chatLLM: async (_, system, user) => {
    asked.push({ system, user });
    return reply ?? Promise.reject(Error("stub")); } } };
const { setGlobalContext } = require("../lib/context");
const { dialogueMethods } = require("../lib/npc/dialogue");
// Returns the prompt of a review of an empty town with town's parts.
// The model answers with answer, or fails when that is null.
async function prompt(town = {}, answer = null) {
  asked.length = 0;
  reply = answer;
  setGlobalContext({ behaviors: {}, dayTime: async () => "noon",
    team: { online: () => [], humans: () => [], recentWork: () => "",
      work: { entries: [] } },
    todo: { data: { items: [] }, text: () => "" },
    inventory: { summary: () => "" }, news: { historyText: () => "" },
    allPlaces: () => ({}), works: { data: { projects: [] } },
    villagers: { list: () => [] }, playerBuilds: { recent: () => [] },
    ...town });
  await dialogueMethods.review.call({ name: "Gemini", cfg: { llm: {} } }, {});
  assert.equal(asked.length, answer ? 2 : 1); // 2: a helper's advice first
  return asked.at(-1);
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

test("review() starts one machine at a time, assigned or proposed",
  async () => {
    const items = [], todo = { data: { items }, open: () => items,
      text: () => "", add: (text) => items[items.push(
        { id: items.length, text, status: "open" }) - 1],
      update: (id, change) => Object.assign(items[id], change) };
    const plan = JSON.stringify({ propose: [{ task: "build a redstone item "
      + "sorter" }], assign: ["design an automatic farm", "check the mine",
      "design a redstone golem farm"].map((task) => ({ npc: "Qwen", task })) });
    await prompt({ todo, buildResearch: { turn: async () => [] },
      news: { historyText: () => "", data: {}, save: () => {} },
      team: { humans: () => [], recentWork: () => "", addWork: () => {},
        online: () => [{ name: "Qwen", cfg: {}, agendaFor: () => [] }],
        isNpc: () => true, work: { entries: [] } } }, plan);
    assert.deepEqual(items.map(({ text, status }) =>
      `${status} ${text.split(" ").at(-1)}`),
    ["open farm", "open mine", "proposed sorter", "proposed farm"]);
  });
