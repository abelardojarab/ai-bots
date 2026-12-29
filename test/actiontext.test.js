// What an NPC's model wrote as an action, as the NPCs read it.
const test = require("node:test");
const assert = require("node:assert/strict");
const { labelOf, readAction } = require("../lib/npc/actiontext");

test("a build goes up at the spot of its job, unless the job names its style",
  () => {
    const read = (type, text, job) =>
      labelOf(readAction([null, type, text], job));
    const job = "Build a treehouse by tall houses at -80 20.";
    // the last is what the to-do itself says, without a model
    for (const style of ["medieval_house", "a Medieval_House", "house",
      "the hut", "at -80 20", "", undefined, "tall houses",
      "a treehouse by tall houses at -80 20."]) {
      assert.equal(read("Build", style, job),
        "design a treehouse by tall houses at -80 20");
    }
    assert.equal(read("build", "house", "Build a shop by a small cabin at 9 9"),
      "design a shop by a small cabin at 9 9");
    assert.equal(read("design", "a shed", job), "design a shed at -80 20");
    assert.equal(read("design", "a shed at 1 2", job), "design a shed at 1 2");
    assert.equal(read("design", "a shed", "Build a shed"), "design a shed");
    assert.equal(read("mine", "8", job), "mine 8");
    assert.equal(read("build", "<small_cabin>", "Build a home"),
      "build small_cabin");
    assert.equal(read("build", "small_cabin"), "build small_cabin");
    assert.equal(read("build", "a Small_Cabin by 9 9",
      "Build a small cabin at 9 9"), "build small_cabin");
    assert.equal(read("build", "desert_temple_1",
      "Build desert_temple_1 at 9 9"), "build desert_temple_1");
  });

test("fishing is read as fish", () => assert.equal(
  labelOf(readAction([null, "Fishing", "3"])), "fish 3"));

test("a label names the friend and is cut for the work log", () => {
  assert.equal(labelOf({ type: "bake" }), "bake");
  assert.equal(labelOf({ type: "gift", text: "cake", friend: "Al" }),
    "gift cake for Al");
  assert.equal(labelOf({ type: "design", text: "x".repeat(99) }).length, 80);
});
