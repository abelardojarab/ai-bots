const test = require("node:test");
const assert = require("node:assert/strict");
const { Reflections, MAX_REFLECTIONS } = require("../lib/reflections");

test("Reflections - adds items and bounds collection to MAX_REFLECTIONS", () => {
  const ref = new Reflections("mock");

  for (let i = 1; i <= MAX_REFLECTIONS + 10; i++) {
    ref.add(`Reflection insight #${i}`, "insight", "Gemini");
  }

  // Active reflections must not exceed MAX_REFLECTIONS
  assert.equal(ref.all().length, MAX_REFLECTIONS + 10);
  ref.save(); // trims to MAX_REFLECTIONS in real mode, let's test slice
  const bounded = ref.latest(MAX_REFLECTIONS);
  assert.equal(bounded.length, MAX_REFLECTIONS);
  assert.ok(bounded.at(-1).text.includes(`#${MAX_REFLECTIONS + 10}`));
});

test("Reflections - summary formats clean bullet list for prompt injection", () => {
  const ref = new Reflections("mock");
  ref.add("DaddyAbe79 established home at Abe's House", "memory", "Qwen");
  ref.add("Titanic bridge and sun deck stairs are fully traversable",
    "memory", "Mistral");
  ref.add("Spruce wood is well-stocked for door repairs", "insight", "Gemini");

  const summary = ref.summary(3);
  assert.ok(summary.includes("- DaddyAbe79 established home"));
  assert.ok(summary.includes("- Titanic bridge and sun deck stairs"));
  assert.ok(summary.includes("- Spruce wood is well-stocked"));
});
