// Every action that the bots are told about can be carried out.
const test = require("node:test");
const assert = require("node:assert/strict");
const { ACTIONS } = require("../lib/npc/actionlist");
const { EXTRA } = require("../lib/npc/actions");

// Handled by dispatchAction (ask, split), enqueueHuman (stop) and
// baseRunTask in bots.js, which a test cannot load.
const ELSEWHERE = ["ask", "split", "stop", "build", "design", "plant",
  "lights", "mural", "decorate", "remember", "learn", "home", "guide"];

test("the list has the jobs of to-dos, and each has a handler", () => {
  const names = ACTIONS.flatMap((line) => {
    const [command] = line.split(" - ");
    // "garden | animals | ...": each of the words is an action
    return /^ACTION: [a-z]+( \| [a-z]+)+$/.test(command)
      ? command.slice("ACTION: ".length).split(" | ")
      : [...line.matchAll(/ACTION: ([a-z_]+)/g)].map((match) => match[1]);
  });
  assert.ok(names.includes("smelt") && names.includes("garden"));
  assert.ok(names.includes("maintenance"));
  assert.deepEqual(names.filter((name) =>
    !(name in EXTRA) && !ELSEWHERE.includes(name)), []);
});
