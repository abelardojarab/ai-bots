// A to-do closes only on work that it started itself.
const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../lib/core");
let replies, asked, note, ended, prompts, ran, npc, item;
// answers with the next of replies, and with the last one again and again
core.chatLLM = async (llm, system, user) => {
  asked = true;
  prompts.push({ system, user });
  const reply = replies.length > 1 ? replies.shift() : replies[0];
  if (reply instanceof Error) throw reply;
  return typeof reply === "function" ? reply() : reply;
};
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
// answering with answer, or with each of a list in turn; one that is a
// function is called for it. Those tasks are lost if drop is set. The action
// strays logs work of the type logs, by the NPC by. The jobs that log for
// themselves return did, and cancel interrupts them. The land office says
// land. Returns how the to-do ends, with the last note on it in note, the
// last work in ended, whether the model was called in asked, with what in
// prompts, and the tasks that ran for the to-do in ran.
async function outcome(text, answer, { drop = false, logs, by = "Qwen", did,
  cancel, paid, land, asked: first, label } = {}) {
  replies = [answer].flat();
  asked = false;
  prompts = [];
  ran = [];
  const entries = [], queue = [], todo = new Todo("mock");
  async function job() { this.cancel = cancel; return did; }
  npc = { ...methods, cfg: { paid }, name: "Qwen", history: new Map(),
    bot: { entity: { position: { x: 1, y: 69, z: 1 } } },
    say: async () => {}, persona: () => "", queue,
    syncWithMayorToUnblock: async () => {},
    smeltIron: job, cookAhead: job, shopForPantry: job, furnish: job,
    outfit: job, wardrobe: job, penPatrol: job,
    enqueue: (task) => queue.push(task),
    enqueueHuman: (task) => queue.push(task) };
  const addWork = (entry) =>
    entries.push({ started: Date.now(), status: "in_progress", ...entry });
  EXTRA.strays = async () => addWork({ by, type: logs, label,
    status: "done" });
  setGlobalContext(new TownContext({ todo, state: {},
    land: { answerTo: () => land },
    behaviors: { dedupe: { animals: { radius: 9, minutes: 60 } } },
    allPlaces: () => ({}), dayTime: async () => null, findPlace: () => null,
    news: { data: {} }, baseRunTask: async () => {}, team: { addWork,
      isNpc: () => true, blockAt: () => null, entities: () => [],
      get: () => npc, humans: () => [], online: () => [npc],
      snapshot: { players: {} }, work: { entries },
      similarWork: () => ({ by: "Mistral", started: Date.now(),
        label: "animals", status: "done" }),
      updateWork: (id, patch) => Object.assign(entries[id - 1], patch) } }));
  item = todo.add(text, "Gemini (boss)");
  if (first) item.asked = first;
  await npc.workTodo(item);
  await npc.runTask({ type: "animals", agenda: true });
  while (queue.length) {
    const task = queue.shift();
    npc.cancel = false;
    if (task.type === "todocheck") await npc.runTask({ type: "stroll" });
    else if (drop) continue;
    else ran.push(`${task.type} ${task.text}`.trim());
    await npc.runTask(task).catch(() => {});   // as runQueue() does
  }
  note = item.notes.at(-1);
  ended = entries.at(-1);
  return item.status;
}

test("a to-do is done when the work it started is, though another did the "
  + "same lately", async () => {
  assert.equal(await outcome("animals"), "done");
  assert.match(note, /finished: fed 3 cows/);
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

test("a job that only said why it cannot be done does not close its to-do",
  async (context) => {
    context.mock.method(EXTRA, "path", methods.pathTask);
    assert.equal(await outcome("path along the seawall"), "blocked");
    assert.equal(ended.status, "nothing");
    assert.match(note, /Where should the path go\?/);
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

const TEND = "Tend the farm and bring bread to the storehouse";
EXTRA.goto = async () => {};
EXTRA.farm = async () => "9 wheat harvested";
EXTRA.bake = async () => "baked 4 bread";
EXTRA.mine = async () => "4 coal";
EXTRA.fish = async () => "3 cod";
EXTRA.gate = async ({ text }) => `the gate is ${text}`;
EXTRA.harvest = async () => { throw new Error("nothing ripe"); };

test("a written job goes on, from what each step did, until it is done",
  async () => {
    assert.equal(await outcome(TEND, ["ACTION: goto farm",
      "**ACTION: farm**", "ACTION: `bake` - bake bread from wheat",
      "**DONE: farm and bread**"]), "done");
    assert.match(note, /finished: farm and bread$/);
    assert.deepEqual(ran, ["goto farm", "farm", "bake"]);
    assert.equal(prompts.length, 4);
    const { system, user } = prompts[3];
    assert.match(user, /1\. goto farm -> done\n2\. farm -> done: 9 wheat/);
    assert.match(user, /Around you now: Area within 12 blocks of 1 69 1/);
    assert.match(system, /^ACTION: smelt/m);
    assert.doesNotMatch(system, /^ACTION: (come|ask|undo|home)\b/m);
  });

test("a step that failed is tried again or another way", async () => {
  assert.equal(await outcome(TEND, ["ACTION: harvest wheat",
    "ACTION: harvest wheat", "ACTION: bake", "DONE"]), "done");
  assert.match(note, /finished: all of it/);
  assert.deepEqual(ran, ["harvest wheat", "harvest wheat", "bake"]);
  assert.equal(prompts.length, 4);
  assert.match(prompts[1].user, /harvest wheat -> failed: nothing ripe/);
});

test("a job is blocked when the model finds no way, or no step worked",
  async () => {
    assert.equal(await outcome(TEND, ["ACTION: goto farm",
      "OPEN: all\n**IMPOSSIBLE:** no such farm"]), "blocked");
    assert.match(note, /: no such farm/);
    await outcome(TEND, ["ACTION: farm", "IMPOSSIBLE:"]);
    assert.match(note, /I found no way to do it/);
    // a walk there is not the work
    assert.equal(await outcome(TEND, ["ACTION: goto farm",
      "ACTION: harvest wheat", "DONE: harvested"]), "blocked");
    assert.equal(await outcome(TEND, ["ACTION: harvest wheat",
      "DONE: harvested"]), "blocked");
    assert.match(note, /nothing ripe/);
    // a build that nobody asked for does not start
    assert.equal(await outcome(TEND, ["ACTION: farm",
      "ACTION: build small_cabin"]), "blocked");
    assert.match(note, /could not start build small_cabin/);
  });

test("a job is done when the model says so, though its last step failed",
  async () => {
    assert.equal(await outcome(TEND, ["ACTION: farm",
      "ACTION: harvest wheat", "DONE: farm had it all"]), "done");
    assert.match(note, /finished: farm had it all/);
    assert.deepEqual(ran, ["farm", "harvest wheat"]);
  });

test("a job has five steps at most", async () => {
  const sides = ["north", "east", "west"];
  assert.equal(await outcome("Work the gates.", ["open", "shut"].flatMap(
    (move) => sides.map((side) => `ACTION: gate ${move} ${side}`))), "blocked");
  assert.equal(ran.length, 5);
  assert.match(note, /after gate open north, .*; next: gate shut west/);
});

test("after a walk, only the model can say that the job is done", async () => {
  assert.equal(await outcome("Check on the farm for me", ["ACTION: goto farm",
    "DONE: it is fine"]), "done");
  for (const answer of [new Error("timeout"), "ACTION: goto farm"]) {
    assert.equal(await outcome(TEND, ["ACTION: goto farm", answer]),
      "blocked");
    assert.match(note, /I only walked there/);
  }
  // work that failed still counts after a walk
  assert.equal(await outcome(TEND, ["ACTION: harvest wheat",
    "ACTION: goto farm", new Error("timeout")]), "blocked");
  assert.match(note, /nothing ripe/);
});

test("a walk alone finishes only a to-do that was first asked as one",
  async () => {
    const paid = true;
    for (const [text, options] of [["goto farm", { asked: "Fix the lamp" }],
      ["Fix the lamp", { paid }], ["Walkway repair", { paid }],
      ["Fix the walk", { paid }],
      ["goto farm", { asked: "Go to the lamp and fix it" }],
      ["goto farm", { asked: "Visit the lamp, then fix it" }]]) {
      assert.equal(await outcome(text, "ACTION: goto farm", options),
        "blocked", options.asked ?? text);
      assert.match(note, /I only walked there/);
    }
    for (const [text, options] of [["goto farm", {}],
      ["goto farm", { asked: "Visit the andesite island" }],
      ["goto farm", { asked: "Go to the farm" }],
      ["goto farm", { asked: "walk to the farm" }],
      ["Visit the farm", { paid }]]) {
      assert.equal(await outcome(text, "ACTION: goto farm", options), "done");
    }
    assert.equal(await outcome("Fix the lamp", "ACTION: farm", { paid }),
      "done", "that was work");
  });

test("the model reads how a rewritten to-do was first asked", async () => {
  await outcome(TEND, ["ACTION: farm", "DONE: fine"], { asked: "Get bread" });
  assert.match(prompts.at(-1).user, /first asked: Get bread\n/);
  await outcome(TEND, ["ACTION: farm", "DONE: fine"]);
  assert.doesNotMatch(prompts.at(-1).user, /first asked/);
});

test("a walk or work that failed is not done, whatever the model says",
  async (context) => {
    context.mock.method(EXTRA, "goto",
      async () => { throw new Error("no path"); });
    context.mock.method(EXTRA, "farm", async () => { npc.cancel = true; });
    for (const answer of ["DONE: I am there", new Error("timeout")]) {
      assert.equal(await outcome(TEND, ["ACTION: goto farm", answer]),
        "blocked");
      assert.match(note, /no path/);
      assert.equal(await outcome(TEND, ["ACTION: farm", answer]), "blocked");
      assert.match(note, /it didn't work/);
    }
  });

test("a job that waits for a player's yes takes no other step",
  async (context) => {
    context.mock.method(EXTRA, "craft", async () => WAITING);
    assert.equal(await outcome(TEND, ["ACTION: craft ladder",
      "ACTION: bake"]), "blocked");
    assert.deepEqual(ran, ["craft ladder"]);
  });

test("the last step tells when the model repeats one that worked, wants "
  + "what is no step, or fails", async () => {
  for (const answer of ["ACTION: farm", "ACTION: come", "ACTION: fly",
    "I like farms", new Error("timeout")]) {
    assert.equal(await outcome(TEND, ["ACTION: farm", answer]), "done");
    assert.match(note, /finished: 9 wheat harvested/);
    assert.deepEqual(ran, ["farm"]);
  }
  for (const again of ["mine", "mine 8"]) {
    await outcome(TEND, ["ACTION: mine 8", `**ACTION: ${again}**`]);
    assert.deepEqual(ran, ["mine 8"]);
  }
});

test("the model is asked once by a paid NPC, and when there is no land or no "
  + "first step", async () => {
  assert.equal(await outcome(CHECK, "I like farms"), "blocked");
  assert.equal(prompts.length, 1);
  for (const more of [{ paid: true }, { land: "waiting" }]) {
    await outcome(TEND, ["ACTION: harvest wheat", "ACTION: bake"], more);
    assert.equal(prompts.length, 1);
  }
});

test("nothing changes a to-do that was closed, given away or interrupted "
  + "while the model was thinking", async () => {
  const taken = { status: "claimed", assignee: "Mistral" };
  for (const change of [{ status: "cancelled" }, { status: "done" },
    { status: "abandoned" }, taken]) {
    for (const then of ["ACTION: bake", "IMPOSSIBLE: no"]) {
      assert.equal(await outcome(TEND, ["ACTION: farm", () => {
        Object.assign(item, change);
        return then;
      }]), change.status);
      assert.deepEqual(ran, ["farm"]);
      assert.equal(npc.todoItem, null);
    }
  }
  for (const then of ["ACTION: bake", "DONE: yes"]) {
    assert.equal(await outcome(TEND, ["ACTION: farm", () => {
      npc.cancel = true;
      return then;
    }]), "working");
    assert.deepEqual(ran, ["farm"]);
  }
});

test("the model is not asked about a to-do cancelled during a step",
  async (context) => {
    context.mock.method(EXTRA, "farm",
      async () => { item.status = "cancelled"; });
    assert.equal(await outcome(TEND, "ACTION: farm"), "cancelled");
    assert.equal(prompts.length, 1);
  });

test("a to-do reopened during a long step goes on", async () => {
  let taken;
  assert.equal(await outcome(TEND, ["ACTION: farm", () => {
    Object.assign(item, { status: "open", assignee: null });
    return "ACTION: bake";
  }, () => {
    taken = `${item.status} ${item.assignee}`;
    return "DONE: all";
  }]), "done");
  assert.equal(taken, "working Qwen");
  assert.deepEqual(ran, ["farm", "bake"]);
});

test("a build and a design are one job of a to-do", async () => {
  const [cabin, barn] = ["build small_cabin", "design a barn"];
  for (const [first, then] of [[cabin, barn], [barn, cabin]]) {
    assert.equal(await outcome("Our shed: build it.",
      [`ACTION: ${first}`, `ACTION: ${then}`]), "done");
    assert.deepEqual(ran, [first]);
  }
});

test("a mine or fish step runs again only when it asks for more", async () => {
  for (const [first, then, again] of [
    ["mine 64", "mine coal, diamonds", false], ["mine 32", "mine coal", false],
    ["mine 64", "mine 200", false], ["mine", "mine 64 coal", true],
    ["fish 3", "fish for 2 minutes", false], ["fish 4", "fish 9", false],
    ["fish", "fish 3", true]]) {
    await outcome("Coal and cod are short.",
      [`ACTION: ${first}`, `ACTION: ${then}`, "DONE"]);
    assert.deepEqual(ran, again ? [first, then] : [first], then);
  }
});

test("a mining run that failed is tried in other words", async (context) => {
  context.mock.method(EXTRA, "mine", async () => {
    throw new Error("no pickaxe");
  });
  await outcome("Coal is short.",
    ["ACTION: mine 64", "ACTION: mine coal", "DONE"]);
  assert.deepEqual(ran, ["mine 64", "mine coal"]);
});

test("a pen patrol and animal care are one job of a to-do", async () => {
  for (const [logs, then] of [["animals", "penpatrol"],
    ["penpatrol", "animals"]]) {
    await outcome("Pens need care.",
      ["ACTION: strays", `ACTION: ${then}`, "DONE"], { logs });
    assert.deepEqual(ran, ["strays"], then);
  }
});

test("a catch that another job logged counts as one minute", async () => {
  await outcome("Cod is short.", ["ACTION: strays", "ACTION: fish 2", "DONE"],
    { logs: "fish", label: "Caught 3 cod." });
  assert.deepEqual(ran, ["strays", "fish 2"]);
});

test("a to-do that names a spot gets a design for it, once", async () => {
  const short = "tall houses, with a stair, at -80 20";
  const long = `terraced rowhouses, with a cobblestone stair-street and ${
    short}`;
  const build = "ACTION: build medieval_house";
  for (const wish of [short, long]) {
    assert.equal(await outcome(`Build ${wish}.`, [build, build]), "done");
    assert.deepEqual(ran, [`design ${wish}`]);
  }
  // the re-worded design after the to-do's own is not built again
  await outcome(`Build ${short}`, [build, "ACTION: design a shed", "DONE"]);
  assert.deepEqual(ran, [`design ${short}`]);
  // what a player asks for in the chat stays what the model chose
  await npc.dispatchAction([null, "build", "tower"], "Al", `Build ${short}`);
  assert.deepEqual(npc.queue.map(({ type }) => type), ["build"]);
});
