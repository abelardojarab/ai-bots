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
