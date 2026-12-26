// The mayor's help for NPCs that cannot solve something.
const test = require("node:test"), assert = require("node:assert/strict");
const model = {};
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none, writeJSON() {},
  sleep: async () => {}, rcon: async () => "",
  chatLLM: async (...asked) => {
    model.asked.push(asked);
    return model.answer;
  } } };
const { MayorHelp } = require("../lib/mayorhelp");
const { Lessons } = require("../lib/lessons");
const { Scheduler } = require("../lib/scheduler");
const { TownContext, setGlobalContext, getContext } = require("../lib/context");
const { EXTRA, methods } = require("../lib/npc");
const { stepList } = require("../lib/npc/todosteps");
const HOUR = 3600000, NOW = 100 * HOUR;
const ANSWER = { advice: " Go by day. ", rule: "When it is dark, wait.",
  task: "mine at noon" };

// Returns the help in a town with a mayor and Qwen, and what it changed;
// boss are the mayor's settings.
function town({ answer = ANSWER, boss, open = [], found = "" } = {}) {
  Object.assign(model, { asked: [],
    answer: typeof answer === "string" ? answer
      : `Sure: ${JSON.stringify(answer)} Bye.` });
  const said = [], work = [], todos = [], state = {}, saved = [],
    looked = [];
  const npc = (name) => ({ name, cfg: { llm: { model: `${name}'s` } },
    say: async (text, options) => { said.push([name, text, options]); } });
  const npcs = { Gemini: npc("Gemini"), Qwen: npc("Qwen") };
  const lessons = new Lessons(null, "mock");
  const context = new TownContext({ state, lessons,
    saveState: () => saved.push(state.mayorAsked?.length),
    behaviors: { roles: { mayor: "Gemini" }, boss },
    team: { get: (name) => npcs[name], recentWork: () => "Qwen mined",
      addWork: (entry) => work.push(entry),
      mark: (key) => { state.marked = key; } },
    inventory: { summary: () => "coal x4" },
    ideas: { forProblem: async (problem) => { looked.push(problem);
      return found; }, fromGitHub: async (turn) => `${found}${turn}` },
    todo: { open: () => open.map((text) => ({ text })),
      add: (...item) => todos.push(item) } });
  const help = new MayorHelp(context);
  context.register("mayorHelp", help);
  setGlobalContext(context);
  const fail = (type = "mine", at = NOW, reason = "lava", label = "west") =>
    help.failed({ npc: npcs.Qwen, type, label, reason }, at);
  return { ...npcs, help, fail, lessons, said, work, todos, state, saved,
    looked, context };
}

test("the second failure of a kind of job asks the mayor how", async () => {
  const { fail, lessons, said, work, todos, saved } = town();
  assert.equal(await fail(), null);
  assert.equal(await fail("farm"), null);
  assert.equal(await fail(), "Go by day.");
  const [[llm, system, user]] = model.asked;
  assert.equal(model.asked.length, 1);
  assert.equal(llm.model, "Gemini's");
  assert.match(system, /You are Gemini, the mayor/);
  assert.match(system, /no temporary blocks/);
  assert.match(user, /^Helper: Qwen\nProblem: the job "mine" \(west\) failed/);
  assert.match(user, /again: lava\n.*Qwen mined\n.*none\ncoal x4$/);
  assert.equal(lessons.rulesText(), "- When it is dark, wait.");
  assert.deepEqual(todos,
    [["mine at noon", "Gemini (boss)", { assignee: "Qwen" }]]);
  assert.deepEqual(said, [["Gemini", "Qwen, Go by day.", { routine: true }]]);
  assert.match(work[0].label, /^helped Qwen with the job "mine".*Go by day/);
  assert.deepEqual(saved, [1]);
});

test("old failures, walks, to-dos and stopped jobs do not count", async () => {
  const { fail } = town();
  for (const type of ["walk", "todo", "todocheck"]) {
    for (let i = 0; i < 3; i++) assert.equal(await fail(type), null);
  }
  for (let i = 0; i < 3; i++) await fail("mine", NOW, "stopped");
  await fail("mine", NOW);
  await fail("mine", NOW + 3 * HOUR);
  assert.equal(model.asked.length, 0);
});

test("a kind of job is asked about again after 6 hours only", async () => {
  const { fail } = town();
  const twice = async (at) => {
    await fail("mine", at);
    await fail("mine", at);
  };
  await twice(NOW);
  await twice(NOW + 5 * HOUR);
  assert.equal(model.asked.length, 1);
  await fail("mine", NOW + 6 * HOUR);
  assert.equal(model.asked.length, 2, "with the last failure before it");
  await fail("mine", NOW + 13 * HOUR);
  assert.equal(model.asked.length, 2, "one failure is not enough again");
  await fail("farm", NOW + 13 * HOUR);
  await fail("farm", NOW + 13 * HOUR);
  assert.equal(model.asked.length, 3);
  await fail("bake", NOW + 14 * HOUR);
  await fail("bake", NOW + 14 * HOUR);
  assert.equal(model.asked.length, 4, "another kind need not wait");
});

test("the paid model is asked so often a day", async () => {
  const { help, Qwen, Gemini, state } = town({ boss: { helpPerDay: 2,
    model: "neon" } });
  const ask = (at, npc = Qwen) => help.ask({ npc, problem: "dark" }, at);
  assert.equal(await ask(NOW, Gemini), null, "not itself");
  assert.equal(await ask(NOW, null), null);
  assert.ok(await ask(NOW));
  assert.ok(await ask(NOW + HOUR));
  assert.equal(await ask(NOW + 2 * HOUR), null);
  assert.equal(model.asked.length, 2);
  assert.equal(model.asked[0][0].model, "neon");
  assert.ok(await ask(NOW + 24 * HOUR), "the first is a day old");
  assert.equal(state.mayorAsked.length, 2);
  const many = town();
  for (let i = 0; i < 9; i++) {
    await many.help.ask({ npc: many.Qwen, problem: "dark" }, NOW);
  }
  assert.equal(model.asked.length, 8, "without a setting");
});

test("an answer without advice changes nothing", async () => {
  for (const answer of ["no idea", { rule: "When x, y." }, { advice: 7 }]) {
    const { help, Qwen, lessons, todos, said } = town({ answer });
    assert.equal(await help.ask({ npc: Qwen, problem: "dark" }), null);
    assert.deepEqual([lessons.rulesText(), todos, said], ["", [], []]);
  }
});

test("a to-do is added only for something new to try", async () => {
  for (const [task, open, added] of [["", [], 0], [{ do: "x" }, [], 0],
    ["Mine", ["mine"], 0], ["x".repeat(200), ["mine"], 1]]) {
    const { help, Qwen, todos } = town({ answer: { advice: "a".repeat(400),
      task }, open });
    const advice = await help.ask({ npc: Qwen, problem: "dark" });
    assert.equal(advice.length, 300);
    assert.equal(todos.length, added);
    if (added) assert.equal(todos[0][0].length, 180);
  }
});

test("an NPC can ask by itself", async () => {
  const { Qwen, said } = town({ boss: { helpPerDay: 1 } });
  const task = { text: "no way into the mine" };
  assert.equal(await EXTRA.askmayor.call(Qwen, task), "Go by day.");
  assert.match(model.asked[0][2], /Problem: no way into the mine/);
  await EXTRA.askmayor.call(Qwen, task);
  assert.match(said.at(-1)[1], /no answer/);
});

test("unblocking a to-do makes a rule too", async () => {
  const { Qwen, lessons } = town({ answer: { explanation: "Go around.",
    clarifiedTask: "goto farm", rule: "When a gate is shut, open it." } });
  const { todo } = getContext();
  const item = { id: 1, text: "farm", status: "blocked" };
  Object.assign(todo, { get: () => item, update: () => {} });
  Object.assign(Qwen, { enqueue: () => {}, isRoutine: () => true });
  await methods.syncWithMayorToUnblock.call(Qwen, item, "shut", "Gemini");
  assert.equal(lessons.rulesText(), "- When a gate is shut, open it.");
  assert.match(model.asked[0].join(), /no temporary blocks/);
});

// Has a blocked to-do unblocked, for Qwen or by the mayor for itself, with
// the answer of the mayor's model. Returns what became of the to-do, what
// was asked and said, and which NPC goes on with it.
async function unblocked(own, answer, asked) {
  const { Qwen, Gemini, said } = town({ answer });
  const item = { id: 1, text: "Fix the lock", status: "blocked",
    asked };
  const next = [];
  Object.assign(getContext().todo, { get: () => item,
    update: (id, patch, note) => Object.assign(item, patch, { note }) });
  for (const npc of [Qwen, Gemini]) {
    Object.assign(npc, { isRoutine: () => true,
      enqueue: () => next.push(npc.name) });
  }
  await (own ? methods.mayorSelfUnblock.call(Gemini, item, "shut")
    : methods.syncWithMayorToUnblock.call(Qwen, item, "shut", "Gemini"));
  assert.equal(model.asked.length, 1);
  return { item, said, next, asked: model.asked[0].join("\n") };
}

test("the mayor unblocks a to-do with an action from the helpers' list, and "
  + "the one who had it goes on", async () => {
  const task = "maintenance", explanation = "Do a round.";
  for (const [own, answer, name] of [
    [false, { clarifiedTask: task, explanation, takeOver: true }, "Qwen"],
    [true, { revisedTask: task, explanation }, "Gemini"]]) {
    const { item, next, asked } = await unblocked(own, answer);
    assert.ok(asked.includes(stepList()), name);
    assert.match(stepList(), /^ACTION: fish /m);
    assert.deepEqual([item.text, item.status, item.assignee, next],
      [task, "open", name, [name]]);
  }
});

test("the mayor reads and keeps the first wording of a to-do", async () => {
  const task = "maintenance";
  for (const [own, answer] of [[false, { clarifiedTask: task }],
    [true, { revisedTask: task }]]) {
    const { item, asked } = await unblocked(own, answer);
    assert.equal(item.asked, "Fix the lock");
    assert.doesNotMatch(asked, /first asked/);
    const again = await unblocked(own, answer, "Mind the door");
    assert.equal(again.item.asked, "Mind the door");
    assert.match(again.asked, /"Fix the lock" \(first asked as "Mind the d/);
  }
});

test("a to-do that no action can do is set aside, and the mayor says why",
  async () => {
    const explanation = "Nobody can pick locks.";
    for (const [own, answer, why = "No action can do it."] of [
      [false, { clarifiedTask: " ", explanation }, explanation],
      [true, { revisedTask: " ", explanation }, explanation],
      [true, { revisedTask: "", explanation: " " }],
      [false, { clarifiedTask: "", explanation: { why: "x" } }]]) {
      const { item, said, next } = await unblocked(own, answer);
      assert.deepEqual([item.text, item.status, next],
        ["Fix the lock", "abandoned", []]);
      assert.ok(Date.parse(item.finished));
      assert.equal(item.note, `Gemini: ${why}`);
      assert.ok(said.at(-1)?.[1].endsWith(why));
    }
  });

test("an answer without a task opens the to-do again", async () => {
  for (const [own, answer] of [[false, { clarifiedTask: { do: "x" } }],
    [true, { revisedTask: { do: "x" } }], [false, "no idea"],
    [true, "no idea"]]) {
    const { item, next } = await unblocked(own, answer);
    assert.deepEqual([item.text, item.status, next],
      ["Fix the lock", "open", []]);
  }
});

test("every NPC is told the rules", () => {
  // answers any property and call of the town's other services
  const anything = new Proxy(function () {}, { apply: () => anything,
    get: (_, key) => (key === Symbol.toPrimitive ? () => ""
      : key === Symbol.iterator ? function* () {} : anything) });
  const { lessons } = town();
  const known = new TownContext({ lessons,
    behaviors: { personaRules: [] } });
  const told = () => {
    setGlobalContext(new Proxy(known, { get: (parts, key) =>
      (key in parts ? parts[key] : anything) }));
    return { ...methods, name: "Qwen", queue: [], cfg: {},
      mainPlacesText: () => "", furnitureText: () => "",
      wardrobeText: () => "", pantryText: () => "" }.persona("Steve");
  };
  assert.doesNotMatch(told(), /mayor's rules/);
  lessons.addRule({ text: "When it rains, stay in.", by: "Gemini" });
  assert.match(told(), /mayor's rules[^\n]*:\n- When it rains, stay in\./);
});

test("the mayor gets what the adviser found on the internet", async () => {
  const { help, Qwen, looked } = town({ found: "Use a torch." });
  await help.ask({ npc: Qwen, problem: "dark" });
  assert.deepEqual(looked, ["dark"]);
  assert.equal(model.asked.length, 1);
  assert.match(model.asked[0][2],
    /coal x4\nWhat your adviser found on the internet: Use a torch\.$/);
});

test("the mayor sees its rules, and the work log a short problem", async () => {
  const { help, Qwen, lessons, work } = town();
  lessons.addRule({ text: "When it rains, stay in.", by: "Gemini" });
  await help.ask({ npc: Qwen, problem: "d".repeat(100) });
  assert.deepEqual([model.asked.length, work.length], [1, 1]);
  assert.match(model.asked[0][2], /so far: [^]*rains, stay in/);
  assert.match(work[0].label, /with d{80}: Go by day\.$/);
});

test("once a week the rules get ideas from GitHub", async () => {
  const { Gemini, lessons, state, work, said, context, saved } = town({
    found: "x/y",
    boss: { model: "neon" }, answer: { rules: [" ", 7, "When dark, wait.",
      "When a variable is null, retry.", "When wet, dry.", "When a, b."],
    code: ["Share a map (x/y) ", {}] } });
  context.team.humans = () => ["Steve"];
  lessons.addRule({ text: "When it rains, stay in.", by: "Gemini" });
  lessons.add({ type: "mine", text: "When lava, seal it." });
  state.codeIdeas = Array(20).fill("old");
  const label = "ideas from GitHub: 2 new rules; for the program: "
    + "Share a map (x/y)";
  assert.equal(await EXTRA.improverules.call(Gemini), label);
  assert.deepEqual([model.asked.length, work.length], [1, 1]);
  const [[llm, , user]] = model.asked;
  assert.equal(llm.model, "neon");
  assert.match(user, /it rains[^]*seal it[^]*projects:\nx\/y0$/);
  assert.equal(lessons.rulesText(), "- When it rains, stay in.\n"
    + "- When dark, wait.\n- When wet, dry.");
  assert.deepEqual([state.codeIdeas.length, state.codeIdeas.at(-1)],
    [20, "Share a map (x/y)"]);
  assert.deepEqual([work[0].label, said[0][1], state.ruleLooks],
    [label, label, 1]);
  assert.equal(saved.length, 1);
  assert.equal(state.marked, "ruleIdeas", "not due again at once");
  assert.match(model.asked[0][1], /no temporary blocks/);
  context.team.humans = () => [];
  model.answer = JSON.stringify({ code: ["c".repeat(300)] });
  await EXTRA.improverules.call(Gemini);
  assert.equal(state.codeIdeas.at(-1).length, 240);
  model.answer = "{}";
  assert.equal(await EXTRA.improverules.call(Gemini),
    "ideas from GitHub: 0 new rules");
  assert.equal(model.asked.length, 3);
  assert.match(model.asked[2][2], /x\/y2$/, "another search");
  assert.equal(said.length, 1);
});

test("the mayor looks for rules every so many days", () => {
  const week = { everyDays: 7 };
  const duty = ({ mayor = "mayor", ruleIdeas = week, due = true }) =>
    new Scheduler({ behaviors: { ruleIdeas }, team: { due: (key, minutes) =>
      due && key === "ruleIdeas" && Math.abs(minutes) % (7 * 24 * 60) === 0 } })
      .ruleDuty(mayor);
  assert.deepEqual(duty({}), { key: "ruleIdeas", who: "mayor", paidOk: true,
    task: { type: "improverules" } });
  for (const not of [{ mayor: null }, { due: false },
    { ruleIdeas: { everyDays: 0 } }, { ruleIdeas: { everyDays: -7 } },
    { ruleIdeas: null }]) {
    assert.equal(duty(not), null);
  }
});

test("without ideas or a usable answer it is tried again a day later",
  async () => {
    const { help, Gemini, context, state } = town();
    const { team, behaviors, ideas } = context;
    let kept = 0;
    Object.assign(team, { schedule: {}, persist: () => { kept++; } });
    ideas.fromGitHub = async () => "";
    assert.match(await help.improveRules(Gemini), /no ideas/);
    behaviors.ruleIdeas = { everyDays: 0 };
    await help.improveRules(Gemini);
    assert.deepEqual([team.schedule, kept], [{}, 0], "it is switched off");
    behaviors.ruleIdeas = { everyDays: 7 };
    const again = async () => {
      team.schedule.ruleIdeas = 0;
      assert.match(await help.improveRules(Gemini), /no ideas/);
      const wait = 7 * 24 * HOUR - (Date.now() - team.schedule.ruleIdeas);
      assert.ok(Math.abs(wait - 24 * HOUR) < 60000);
    };
    await again();
    assert.equal(model.asked.length, 0, "the paid model rests");
    ideas.fromGitHub = async () => "x/y: Maps.";
    model.answer = "Sorry.";
    await again();
    assert.deepEqual([kept, state.ruleLooks], [2, undefined]);
    assert.equal(model.asked.length, 1);
    assert.equal(model.asked[0][0].model, "Gemini's");
    assert.match(model.asked[0][2], /^Your rules:\nnone\n/);
    model.answer = '{"code": ["Maps"]}';
    team.humans = () => [];
    await help.improveRules(Gemini);
    assert.deepEqual(state.codeIdeas, ["Maps"]);
  });

test("no mayor, no problem or no details", async () => {
  const { help, Qwen, context, state, fail } = town();
  for (const problem of [undefined, "", " "]) {
    assert.equal(await help.ask({ npc: Qwen, problem }), null);
  }
  context.behaviors.roles = {};
  assert.equal(await help.ask({ npc: Qwen, problem: "dark" }), null);
  assert.deepEqual([model.asked.length, state.mayorAsked], [0, undefined]);
  context.behaviors.roles = { mayor: "Gemini" };
  await fail("farm", NOW, "hail", "");
  await fail("farm", NOW, "hail", "");
  assert.equal(model.asked.length, 1);
  assert.match(model.asked[0][2], /"farm" \(no details\) failed again: hail/);
});
