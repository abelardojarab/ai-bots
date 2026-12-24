// The reply limit each NPC's model gets (lib/core.js chatLLM).
const test = require("node:test");
const assert = require("node:assert/strict");
const { chatLLM } = require("../lib/core");

async function limitSent(t, llm, opts) {
  let body;
  t.mock.method(global, "fetch", async (_url, init) => {
    body = JSON.parse(init.body);
    return { ok: true, json: async () => ({ choices: [{ message: { content: "hi" } }] }) };
  });
  assert.equal(await chatLLM({ url: "http://llm", ...llm }, "s", "u", opts), "hi");
  return body.max_tokens;
}

test("a model that thinks gets its allowance on top of the limit", async (t) => {
  assert.equal(await limitSent(t, { thinkingTokens: 1000 }, { maxTokens: 30 }), 1030);
  assert.equal(await limitSent(t, { thinkingTokens: 1000 }), 1800);
});

test("another model gets the caller's limit", async (t) => {
  assert.equal(await limitSent(t, {}, { maxTokens: 30 }), 30);
  assert.equal(await limitSent(t, {}), 800);
});
