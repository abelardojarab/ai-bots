const test = require("node:test");
const assert = require("node:assert/strict");
const { Skills } = require("../lib/skills");

test("Skills - indexing and keyword relevance lookup", () => {
  const builtins = {
    "titanic ship": "RMS Titanic model notes: black hull, white superstructure, four buff funnels.",
    "freeform design": "Procedural volume design using vanilla Minecraft blocks.",
    "building a lighthouse": "Coastal beacon tower with red and white rings.",
  };

  const skills = new Skills(builtins, {}, "mock");   // in-memory: never read or touch the live skills/ library

  // 1. Exact or slug retrieval
  const titanic = skills.get("titanic ship");
  assert.ok(titanic, "should retrieve titanic skill");
  assert.equal(titanic.name, "titanic ship");

  // 2. Keyword relevance lookup
  const rel1 = skills.relevant("we want to build a grand titanic liner");
  assert.ok(rel1.includes("titanic ship"), "should find relevant titanic skill for liner query");

  const rel2 = skills.relevant("how to make a coastal lighthouse");
  assert.ok(rel2.includes("building a lighthouse"), "should find relevant lighthouse skill");

  // 3. Summary formatting
  const summary = skills.summary(5);
  assert.ok(summary.includes("titanic ship"));
  assert.ok(summary.includes("freeform design"));
});

test("Skills - enforces 4-hour rate limit on boss autonomous writes", () => {
  const skills = new Skills({ "test-skill": "basic note" }, {}, "mock");

  // Initial state: boss has not written yet -> allowed
  assert.equal(skills.canBossWriteSkill(), true);

  // Boss writes a skill
  skills.recordBossWrite();

  // Immediately after: cooldown is active -> NOT allowed
  assert.equal(skills.canBossWriteSkill(), false);

  // Simulate 4.5 hours passing
  const idx = skills.index();
  idx.lastBossWriteAt = new Date(Date.now() - 4.5 * 3600000).toISOString();
  assert.equal(skills.canBossWriteSkill(), true);
});

test("Skills - curates summary to MAX_ACTIVE_PROMPT_SKILLS", () => {
  const builtins = {};
  for (let i = 1; i <= 15; i++) {
    builtins[`skill-${i}`] = `Description note for skill number ${i}`;
  }
  const skills = new Skills(builtins, {}, "mock");

  const summary = skills.summary(8);
  const entries = summary.split(" | ");
  assert.ok(entries.length <= 8, `summary should contain at most 8 active skills, got ${entries.length}`);
});

test("Skills - summary ranks often-used skills above slightly newer unused ones", () => {
  const skills = new Skills({ "old favourite": "used a lot", "new idea": "never used" }, {}, "mock");
  const idx = skills.index();
  idx.skills["old-favourite"].uses = 10;
  idx.skills["old-favourite"].updated = new Date(Date.now() - 3 * 86400000).toISOString();
  skills.saveIndex(idx);
  assert.ok(skills.summary(1).startsWith("old favourite"));
});
