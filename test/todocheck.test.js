// A to-do closes only on work that it started itself.
const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../lib/core");
let reply, asked, note, ended;
core.chatLLM = async () => { asked = true; return reply; };
const { TownContext, setGlobalContext } = require("../lib/context");
const { Todo } = require("../lib/todo");
const { EXTRA } = require("../lib/npc/actions");
const { methods } = require("../lib/npc");
const { WAITING } = require("../lib/approval");

EXTRA.animals = async () => "fed 3 cows";
EXTRA.look = async () => "nothing is jammed";
const CHECK = "Check the auto smelter for jams";

// Has Qwen take up a to-do with the text, with a chore of its own running
// before the tasks which that queued and a stroll after them, and the model
// answering with answer. Those tasks are lost if drop is set. The action
// strays logs work of the type logs, by the NPC by. The jobs that log for
// themselves return did, and cancel interrupts them. Returns how the to-do
// ends, with the last note on it in note, the last work in ended, and
// whether the model was called in asked.
async function outcome(text, answer, { drop = false, logs, by = "Qwen", did,
  cancel } = {}) {
  reply = answer;
  asked = false;
  const entries = [], queue = [], todo = new Todo("mock");
  async function job() { this.cancel = cancel; return did; }
  const npc = { ...methods, cfg: {}, name: "Qwen", history: new Map(),
    bot: { entity: { position: { x: 1, z: 1 } } },
    say: async () => {}, persona: () => "", queue,
    syncWithMayorToUnblock: async () => {},
    smeltIron: job, cookAhead: job, shopForPantry: job, furnish: job,
    outfit: job, wardrobe: job, penPatrol: job,
    enqueue: (task) => queue.push(task),
    enqueueHuman: (task) => queue.push(task) };
  const addWork = (entry) =>
    entries.push({ started: Date.now(), status: "in_progress", ...entry });
  EXTRA.strays = async () => addWork({ by, type: logs,
    status: "done" });
  setGlobalContext(new TownContext({ todo, state: {},
    behaviors: { dedupe: { animals: { radius: 9, minutes: 60 } } },
    allPlaces: () => ({}), dayTime: async () => null, findPlace: () => null,
    news: { data: {} }, baseRunTask: async () => {}, team: { addWork,
      isNpc: () => true, get: () => npc, humans: () => [], online: () => [npc],
      snapshot: { players: {} }, work: { entries },
      similarWork: () => ({ by: "Mistral", started: Date.now(),
        label: "animals", status: "done" }),
      updateWork: (id, patch) => Object.assign(entries[id - 1], patch) } }));
  const item = todo.add(text, "Gemini (boss)");
  await npc.workTodo(item);
  await npc.runTask({ type: "animals", agenda: true });
  for (const task of queue) {
    if (task.type === "todocheck") await npc.runTask({ type: "stroll" });
    else if (drop) continue;
    await npc.runTask(task);
  }
  note = item.notes.at(-1);
  ended = entries.at(-1);
  return item.status;
}

test("a to-do is done when the work it started is, though another did the "
  + "same lately", async () => {
  assert.equal(await outcome("animals"), "done");
  assert.equal(await outcome(CHECK, "ACTION: look"), "done");
});

test("a chore that ran meanwhile does not close a to-do", async () => {
  assert.equal(await outcome("animals", "", { drop: true }), "blocked");
  assert.equal(await outcome(CHECK, "ACTION: look", { drop: true }),
    "blocked");
});

test("work that a job logs itself counts, the walk to it and the work of "
  + "others do not",
  async () => {
    const run = (logs, by) =>
      outcome(CHECK, "ACTION: strays", { logs, by });
    assert.equal(await run("tidy"), "done");
    assert.equal(await run("footpath"), "blocked");
    assert.equal(await run("rescue"), "blocked");
    assert.equal(await run("tidy", "Mistral"), "blocked");
    assert.equal(ended.todo, undefined, "another NPC's work is not marked");
  });

const COMMANDS = ["Smelt", "penpatrol", "shopping", "cook", "wardrobe",
  "outfit armor", "outfit everyday", "furnish crafting table"];

test("a job that found nothing to do blocks its to-do, and says why",
  async () => {
    for (const command of COMMANDS) {
      for (const did of [null, ""]) {
        assert.equal(await outcome(command, "", { did }), "blocked", command);
        assert.match(note, /there was nothing to do/, command);
        // a failure would ask the paid mayor for help as well
        assert.equal(ended.status, "nothing", command);
      }
    }
    await outcome("smelt", "", { did: "needs 8 raw iron" });
    assert.match(note, /needs 8 raw iron/);
  });

test("a job that waits for a player's yes blocks its to-do, and says why",
  async (context) => {
    context.mock.method(EXTRA, "craft", async () => WAITING);
    assert.equal(await outcome("craft ladder"), "blocked");
    assert.match(note, /waiting for confirmation/);
  });

test("doors of a to-do wait for no yes to summon wood", async () => {
  setGlobalContext(new TownContext({ team: { addWork() {} },
    inventory: { refresh() {}, count: () => 0 } }));
  const mender = { ...methods, say() {} };
  assert.deepEqual(await mender.carpentry([{ lower: "minecraft:oak_door" }],
    { player: "Alex", todo: 1 }), { fixed: 0 });
});

test("shopping and cooking that did something close a to-do", async () => {
  for (const command of ["cook", "shopping"]) {
    assert.equal(await outcome(command, "", { did: "9 cod" }), "done");
  }
});

test("a job that was interrupted is logged as stopped", async () => {
  await outcome("smelt", "", { did: "", cancel: true });
  assert.equal(ended.status, "stopped");
});

test("a walk home, which logs nothing, does not fail a to-do", async () => {
  assert.equal(await outcome(CHECK, "ACTION: look\nACTION: home"), "done");
});

test("only the exact command of such a job skips the model", async () => {
  for (const command of COMMANDS) {
    await outcome(command, "ACTION: look");
    assert.equal(asked, false, command);
  }
  for (const text of ["smelt 64 raw copper", "furnish the town hall",
    "please smelt", "outfit cloak"]) {
    await outcome(text, "ACTION: look");
    assert.equal(asked, true, text);
  }
});
