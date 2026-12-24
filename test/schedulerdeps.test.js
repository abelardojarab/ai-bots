// bots.js hands the scheduler its parts one by one: one that is left out
// silently ends a duty, or fails every tick. This checks the names in the
// source only, not that a part is registered by then.
const test = require("node:test"), assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const source = (file) =>
  readFileSync(require.resolve(`../${file}`), "utf8");
// Returns the names in "a, b: c, d = 1".
const names = (list) => list.split(",")
  .map((part) => part.split(/[:=]/)[0].trim()).filter(Boolean);

// used only when they are there, and never handed over so far
const OPTIONAL = ["allPlaces", "lessons"];

test("bots.js hands the scheduler every part it uses", () => {
  const code = source("lib/scheduler.js");
  const used = new Set([...code.matchAll(/this\.D\??\.(\w+)/g)]
    .map(([, name]) => name));
  for (const [, list] of code.matchAll(
    /\b(?:const|let|var)\s*\{([^}]+)\}\s*=\s*this\.D(?![.\w?])/g)) {
    for (const name of names(list)) used.add(name);
  }
  const [, given] = source("bots.js")
    .match(/new Scheduler\(\{([^]*?)\n\}\)/);
  const handed = names(given);
  // both lists are read as they should be: one part of each kind
  assert.ok(used.has("pathFix"), "this.D.pathFix");
  assert.ok(used.has("team"), "const { team } = this.D");
  assert.ok(handed.includes("pathFix"));
  assert.deepEqual([...used].filter((name) => !handed.includes(name))
    .sort(), OPTIONAL);
});
