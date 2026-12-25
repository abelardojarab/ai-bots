const test = require("node:test");
const assert = require("node:assert/strict");
const { FACTS, YES, NO, dialogueMethods } = require("../lib/npc/dialogue");
const { setGlobalContext } = require("../lib/context");

test("FACTS regex - correctly classifies canonical queries", () => {
  // 1. Places
  assert.match("what are the main locations?", FACTS.places);
  assert.match("where can we go?", FACTS.places);
  assert.match("list all the places", FACTS.places);

  // 2. Villagers
  assert.match("who are the villagers in town?", FACTS.villagers);
  assert.match("list villager names and jobs", FACTS.villagers);

  // 3. Walls
  assert.match("where are the outer walls?", FACTS.walls);
  assert.match("how big is the city boundary?", FACTS.walls);

  // 4. Stock
  assert.match("what resources do we have in the storehouse?", FACTS.stock);
  assert.match("how many items do we have?", FACTS.stock);

  // 5. Stadium
  assert.match("how big is the stadium?", FACTS.stadium);
  assert.match("stadium dimensions", FACTS.stadium);

  // 6. Agenda
  assert.match("what is your agenda today?", FACTS.agenda);
  assert.match("what is your schedule?", FACTS.agenda);
});

test("YES and NO regex - parses user confirmations", () => {
  const positives = ["yes", "yeah", "yep", "sure", "ok", "okay", "do it", "please do", "confirm", "summon it"];
  for (const p of positives) {
    assert.match(p, YES, `should match positive confirmation: '${p}'`);
  }

  const negatives = ["no", "nope", "don't", "cancel", "never mind", "stop"];
  for (const n of negatives) {
    assert.match(n, NO, `should match negative rejection: '${n}'`);
  }
});

test("Admin commands regex - identifies operator requests", () => {
  const adminRegex = /\b(op|operator|admin|creative|survival|adventure|spectator|gamemode|make it (day|night)|clear weather|stop (the )?rain|spawn ?point|set (my |his |her |their )?spawn|world ?spawn|difficulty|(tp|teleport) [a-z0-9_]+ to)\b/i;

  assert.match("op TardyBridge28", adminRegex);
  assert.match("set TardyBridge28 to creative", adminRegex);
  assert.match("make it day", adminRegex);
  assert.match("clear weather please", adminRegex);
  assert.match("set my spawn point here", adminRegex);
  assert.match("teleport Mistral to me", adminRegex);
  assert.match("difficulty easy", adminRegex);

  // Normal chat shouldn't trigger adminRegex
  assert.doesNotMatch("hello Gemini how are you?", adminRegex);
  assert.doesNotMatch("where is the nearest station?", adminRegex);
});

test("dispatchAction() starts a build or design only when the message asks "
  + "for one, setting up a machine included", async () => {
  setGlobalContext({ behaviors: { dedupe: {} } });
  const started = async (type, message) => {
    const queue = [];
    await dialogueMethods.dispatchAction.call(
      { enqueueHuman: (task) => queue.push(task.type) },
      [null, type, "it"], "Steve", message);
    return queue;
  };
  for (const type of ["build", "design"]) {
    assert.deepEqual(await started(type, "set up an iron golem farm"), [type]);
    assert.deepEqual(await started(type, "set up a picnic"), []);
  }
});
