const test = require("node:test");
const assert = require("node:assert/strict");
const { npcs } = require("../config/npcs.json");
const { NAMES, isNpcName, withoutAssignee, llmOf } = require("../lib/npcs");
const { ensureAddressed } = require("../lib/npc/dialogue");

test("every NPC is known by its name, and nobody else", () => {
  assert.deepEqual([...NAMES].sort(),
    npcs.map((npc) => npc.name).sort());
  assert.equal(isNpcName("Glimmer"), true);
  for (const name of NAMES) assert.equal(isNpcName(name), true, name);
  for (const name of ["Tilda", "", undefined]) {
    assert.equal(isNpcName(name), false, String(name));
  }
});

test("a to-do loses the name of the NPC it is for, in any case", () => {
  for (const name of NAMES) {
    assert.equal(withoutAssignee(`for ${name.toLowerCase()} to bake bread`),
      "bake bread");
  }
  assert.equal(withoutAssignee("Glimmer fix the roof"), "fix the roof");
  for (const text of ["bake bread for Qwen", "glimmering lanterns",
    "Glimmer's roof"]) assert.equal(withoutAssignee(text), text);
});

test("a reply that opens with an NPC's name gets no second name", () => {
  for (const name of NAMES) {
    assert.equal(ensureAddressed(`${name}, look!`, "Abe"), `${name}, look!`);
  }
  assert.equal(ensureAddressed("Look!", "Abe"), "Abe, Look!");
});

test("an NPC's model gets its secret and its thinking allowance", () => {
  const llm = { url: "u", model: "m", extraBody: { a: 1 }, authSecret: "K",
    thinkingTokens: 1000 };
  assert.deepEqual(llmOf({ name: "N", llm }, { K: "s" }), { npc: "N",
    url: "u", model: "m", extraBody: { a: 1 }, thinkingTokens: 1000,
    headers: { Authorization: "Bearer s" } });
  const plain = llmOf({ name: "N", llm: { url: "u", model: "m" } }, {});
  assert.deepEqual([plain.thinkingTokens, plain.headers], [0, {}]);
});

test("a thinking allowance that is not a whole number is refused", () => {
  for (const thinkingTokens of [-1, 1.5, "1000", null]) {
    assert.throws(() => llmOf({ name: "N", llm: { thinkingTokens } }, {}),
      /N's thinkingTokens/, String(thinkingTokens));
  }
});
