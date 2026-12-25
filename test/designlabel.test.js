// The label designBuild() builds under. A stub of lib/core.js (it needs
// the live secrets) answers with the design model's plan.
const test = require("node:test");
const assert = require("node:assert/strict");
require.cache[require.resolve("../lib/core")] = { exports: {
  log: () => {}, readJSON: (_, fallback) => fallback,
  chatLLM: async () => '{"name": "Iron Works", "parts": []}' } };
const { constructionMethods } = require("../lib/construction");

test("a designed machine is built under a name that tells it", async () => {
  const built = [];
  await constructionMethods.designBuild.call({
    ...constructionMethods, cfg: {}, say: async () => {},
    planToBlueprint: () => ({}),
    buildBlueprint: async (_, label) => built.push(label),
  }, "an iron golem farm", "p1");
  assert.deepEqual(built, ["Iron Works iron golem farm"]);
});
