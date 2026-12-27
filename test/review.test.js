// What the mayor's review() asks its model: a stub of lib/core.js (it
// needs the live secrets) records the prompt, then answers reply or fails.
const test = require("node:test"), assert = require("node:assert/strict");
const asked = [];
let reply = null;
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, fallback) => fallback,
  chatLLM: async (llm, system, user) => {
    asked.push({ llm, system, user });
    return reply ?? Promise.reject(Error("stub")); } } };
const { setGlobalContext } = require("../lib/context");
const { dialogueMethods } = require("../lib/npc/dialogue");
const { bigProjectOpen } = require("../lib/approval");
const { Lessons } = require("../lib/lessons");
// Returns the prompt of a review of an empty town with town's parts.
// The model answers with answer, or fails when that is null; what the mayor
// says is added to said.
async function prompt(town = {}, answer = null, said = []) {
  asked.length = 0;
  reply = answer;
  setGlobalContext({ behaviors: {}, dayTime: async () => "noon",
    team: { online: () => [], humans: () => [], recentWork: () => "",
      work: { entries: [] } },
    todo: { data: { items: [] }, text: () => "" },
    inventory: { summary: () => "" }, news: { historyText: () => "" },
    allPlaces: () => ({}), works: { data: { projects: [] } },
    villagers: { list: () => [] }, playerBuilds: { recent: () => [] },
    ...town });
  await dialogueMethods.review.call({ name: "Gemini",
    cfg: { llm: { model: "own" } },
    say: async (text) => said.push(text) }, {});
  // each helper online is asked for advice first
  const { team } = { team: { online: () => [] }, ...town };
  assert.equal(asked.length, team.online().length + 1);
  return asked.at(-1);
}

test("review() has the players' 3 newest builds and a rule, if any",
  async () => {
    const some = await prompt({ playerBuilds: { 
      recent: (count) => [`p1 built a path 1x2x${count}`] } });
    assert.match(some.user, /"playerBuilds":\["p1 built a path 1x2x3"\]/);
    assert.match(some.system, /- PLAYERS' TASTE: "playerBuilds" are/);
    assert.doesNotMatch(Object.values(await prompt()).join(), /playerBuilds/);
  });

test("review() has the builds that got no plot, if any", async () => {
  const some = await prompt({ state: { land: {
    refusals: ["6", "5", "4", "3", "2", "1"].map((what) => ({ what })),
  } } });
  assert.match(some.user, /"noPlotFor":\["5","4","3","2","1"\]/);
  assert.match(some.system, /- LAND: there was no free plot for the builds/);
  assert.doesNotMatch(Object.values(await prompt()).join(), /noPlotFor/);
});

test("review() has the adviser's latest advice, if any", async () => {
  const tips = [{ from: "Qwen", to: "Gemini", at: "9:00", text: "old" },
    { from: "Glimmer", to: "Gemini", at: "15:00", text: "light the pier" }];
  const news = { historyText: () => "", data: { advice: tips } };
  assert.match((await prompt({ news })).user,
    /"adviser":"Glimmer at 15:00: light the pier"/);
  const off = { behaviors: { advice: { enabled: false } }, news };
  const other = { news: { ...news, data: { advice: [
    { from: "Gemini", to: "Qwen", at: "9:00", text: "old" }] } } };
  for (const town of [{}, off, other]) {
    assert.doesNotMatch((await prompt(town)).user, /"adviser"/);
  }
});

test("review() looks at a path its adviser could not solve", async () => {
  const looks = [], next = [];
  let mayor;
  const review = (waiting) => {
    asked.length = 0;
    reply = null;
    setGlobalContext({ behaviors: { advice: { from: "Glimmer" } },
      dayTime: async () => "noon",
      todo: { data: { items: [] }, text: () => "" },
      team: { online: () => [], humans: () => [], recentWork: () => "",
        work: { entries: [] } }, inventory: { summary: () => "" },
      news: { historyText: () => "" }, allPlaces: () => ({}),
      works: { data: { projects: [] } }, villagers: { list: () => [] },
      playerBuilds: { recent: () => [] },
      pathFix: { unsolved: () => ["1 2 3: a wall"],
        next: (who) => { next.push(who); return waiting; } } });
    mayor = { name: "Gemini", busy: "reviewing",
      cfg: { llm: { model: "own" } }, say: async () => {},
      async fixPath(who) {
        looks.push(who);
        this.busy = "looking";
        return "fixed it";
      } };
    return dialogueMethods.review.call(mayor, {});
  };
  await review(null);
  assert.equal(looks.length, 0);
  assert.match(asked.at(-1).user, /"pathProblems":\["1 2 3: a wall"\]/);
  await review({});
  // Glimmer is not online: the mayor takes any spot
  assert.deepEqual(looks, [{ mayor: true, adviser: false }]);
  assert.deepEqual(next.at(-1), { mayor: true, adviser: false });
  assert.match(asked.at(-1).user, /"pathLook":"fixed it"/);
  assert.notEqual(mayor.busy, "looking");
});

test("the adviser asks its own model and keeps the advice for the mayor",
  async (t) => {
    t.after(() => { reply = null; });
    asked.length = 0;
    reply = "light\n the pier";
    const text = () => "", news = { data: {}, historyText: text, save() {} };
    setGlobalContext({ behaviors: { advice: { to: "Gemini" } }, news,
      team: { get: (name) => ({ name }), recentWork: text, addWork() {},
        humans: () => [], work: { entries: [] } },
      todo: { text }, inventory: { summary: text }, works: { summary: text },
      villagers: { summary: text }, animals: { summary: text },
      chatlog: { recent: () => [] } });
    assert.equal(await dialogueMethods.advice.call({ name: "Glimmer",
      cfg: { llm: { model: "own" } } }, {}), "advised the mayor");
    assert.equal(asked.length, 1);
    assert.match(asked[0].system, /You are Glimmer, the mayor's adviser/);
    assert.match(asked[0].system, /Give Gemini, who runs the town/);
    assert.equal(asked[0].llm.model, "own");
    assert.equal(news.data.advice.length, 1);
    const [{ from, to, text: kept }] = news.data.advice;
    assert.deepEqual([from, to, kept], ["Glimmer", "Gemini", "light the pier"]);
  });

test("review() asks to automate first, with the town's machines and gaps",
  async () => {
    const farm = { type: "farm", status: "done", started: Date.now() };
    const { system, user } = await prompt({
      team: { online: () => [], humans: () => [], recentWork: () => "",
        work: { entries: Array(5).fill(farm) } },
      allPlaces: () => ({ "cuisine auto-smokers": {} }),
      works: { data: { projects: [{ label: "golem farm", status: "done" }] } },
      villagers: { list: () => [{ profession: "farmer" }] } });
    assert.match(system, /AUTOMATION FIRST[^]*at most one automation project/);
    assert.match(user, /\(golem farm\); auto smelter \(cuisine auto-smokers/);
    assert.match(user, /"automationGaps":\["bots did \\"farm\\" by hand 5 /);
    assert.match(user, /"1 villager farmers but no auto crop farm for them"/);
  });

test("review() has the reflections drawn from what happened", async () => {
  let facts;
  const reflect = async (npc, given) => { facts = given; };
  await prompt({ reflections: { summary: () => "", reflect },
    team: { online: () => [], humans: () => [], work: { entries: [] },
      recentWork: () => "baked" }, inventory: { summary: () => "9 bread" },
    todo: { data: { items: [] }, text: () => "#1 fish" },
    chatlog: { recent: () => ["Abe: hi", "Qwen: hello"] } });
  assert.deepEqual(facts, { work: "baked", todo: "#1 fish",
    stock: "9 bread", chat: "Abe: hi\nQwen: hello" });
});

test("review() lists the machine designs of the config, if any", async () => {
  const plans = [{ name: "auto smelter", what: "hoppers", needs: "chests" }];
  const { system, user } = await prompt({
    behaviors: { automationPlans: { plans } } });
  assert.match(system, /AUTOMATION DESIGNS: when one of "automationPlans"/);
  assert.match(user, /"automationPlans":\["auto smelter: hoppers \(needs che/);
  for (const behaviors of [{}, { automationPlans: {} }]) {
    assert.match((await prompt({ behaviors })).user, /"automationPlans":\[\]/);
  }
});

// Runs a review with the to-do items ({ text, status, ... }) and the
// model's plan, with the helpers online, and a player too when said is a
// list for what the mayor says; returns each item as "status text". The
// build research suggests upgrades.
async function applied(start, plan, helpers = ["Qwen"], said = null,
  upgrades = []) {
  const items = start.map((item, id) => ({ id, by: "Gemini", ...item }));
  const todo = { data: { items }, text: () => "",
    open: () => items.filter(({ status }) =>
      ["open", "blocked"].includes(status)),
    add: (text, _, more) => items[items.push(
      { id: items.length, text, status: "open", ...more }) - 1],
    update: (id, change) => Object.assign(items[id], change) };
  await prompt({ todo, buildResearch: { turn: async () => upgrades },
    news: { historyText: () => "", data: {}, save: () => {} },
    team: { humans: () => (said ? ["Steve"] : []), addWork: () => {},
      recentWork: () => "",
      online: () => helpers.map((name) =>
        ({ name, cfg: {}, agendaFor: () => [] })),
      isNpc: () => true, work: { entries: [] } } }, JSON.stringify(plan), said);
  return items.map(({ text, status }) => `${status} ${text}`);
}
const forQwen = (...tasks) => tasks.map((task) => ({ npc: "Qwen", task }));

test("an NPC goes by its own agenda", () => {
  setGlobalContext({ agenda: { of: (name) => [`day of ${name}`] } });
  assert.deepEqual(dialogueMethods.agendaFor.call({ name: "Qwen" }),
    ["day of Qwen"]);
});

test("review() plans the day of a helper, not of others or backwards",
  async () => {
    const planned = [], day = [
      { from: 0.4, to: 6000, label: "a", do: "craft" },
      { from: 6000, to: 12000, label: "b", do: "visit" }];
    await prompt({ agenda: { plan: (...each) => planned.push(each) },
      todo: { data: { items: [] }, text: () => "", open: () => [] },
      buildResearch: { turn: async () => [] },
      news: { historyText: () => "", data: {}, save: () => {} },
      team: { humans: () => [], addWork: () => {}, recentWork: () => "",
        online: () => ["Qwen", "Mistral"].map((name) =>
          ({ name, cfg: {}, agendaFor: () => [] })),
        isNpc: () => true, work: { entries: [] } } },
    JSON.stringify({ agenda: { Qwen: day, Steve: day, Mistral: [day[0],
      { from: 9000, to: 8000, label: "c", do: "craft" }] } }));
    assert.deepEqual(planned, [["Qwen", [{ ...day[0], from: 0 }, day[1]]]]);
  });

test("review() starts one machine at a time, assigned or proposed",
  async () => {
    assert.deepEqual(await applied([], {
      propose: [{ task: "build a redstone item sorter" }],
      assign: forQwen("design an automatic farm", "check the mine",
        "design a redstone golem farm") }),
    ["open design an automatic farm", "open check the mine",
      "proposed build a redstone item sorter",
      "proposed design a redstone golem farm"]);
  });

test("review() starts builds outside the walls, tells where, and moves its "
  + "queue on, without a player's OK", async () => {
  assert.deepEqual(await applied([], {
    propose: [{ task: "build a lighthouse", x: 900, z: 900 },
      { task: "build a windmill" }] }),
  ["open build a lighthouse at 900 900", "proposed build a windmill"]);
  assert.deepEqual(await applied([], { assign: [
    { npc: "Qwen", task: "plant trees at 60 30", x: 60, z: 30 },
    { npc: "Qwen", task: "add a bench", x: 1, z: -2 },
    { npc: "Qwen", task: "add a bench", x: 1, z: -2 }] }),
  ["open plant trees at 60 30", "open add a bench at 1 -2"]);
  assert.deepEqual(await applied(
    ["demolish the old mill", "build a bakery"].map((text) =>
      ({ text, status: "proposed" })),
    { propose: [{ task: "build a lighthouse" }] }),
  ["proposed demolish the old mill", "open build a bakery",
    "proposed build a lighthouse"]);
});

test("review() assigns an open job again only in other words, and only when "
  + "it is blocked or its NPC is away",
  async () => {
    const text = "Fish for cod at the jetty and store all caught cod";
    const again = "At the jetty, fish for cod and store what is caught";
    const plan = { assign: forQwen(again, "check the mine") };
    for (const assignee of [undefined, "Qwen"]) {
      assert.deepEqual(await applied([{ text, status: "open", assignee }],
        plan), [`open ${text}`, "open check the mine"]);
    }
    // one that is stuck, or whose NPC is away, is handed over
    assert.deepEqual(await applied([{ text, status: "blocked" }], plan),
      [`blocked ${text}`, `open ${again}`, "open check the mine"]);
    assert.deepEqual(await applied(
      [{ text, status: "open", assignee: "Mistral" }], plan),
    [`open ${text}`, `open ${again}`, "open check the mine"]);
    // but not in the very same words
    assert.deepEqual(await applied([{ text, status: "blocked" }],
      { assign: forQwen(text.toUpperCase()) }), [`blocked ${text}`]);
  });

test("review() expires only queued projects older than a week, also one "
  + "the plan names",
  async () => {
    const daysAgo = (days) => new Date(Date.now() - days * 86400000)
      .toISOString();
    assert.deepEqual(await applied([
      { text: "build a bakery", status: "proposed", created: daysAgo(8) },
      { text: "build a mill", status: "proposed", created: daysAgo(6) },
      { text: "check the mine", status: "open", created: daysAgo(9) }],
    { assign: forQwen("build a bakery") }),
    ["cancelled build a bakery", "open build a mill",
      "open check the mine"]);
  });

test("a queued project a player approves counts as the big one under way",
  async () => {
    const item = { id: 5, text: "build a lighthouse", status: "proposed" };
    setGlobalContext({ team: { get: () => null }, todo: { find: () => item,
      update: (_, change) => Object.assign(item, change) } });
    await dialogueMethods.todoTask.call({ say: async () => {} },
      { message: "approve #5", player: "Steve" });
    assert.equal(item.status, "open");
    assert.equal(bigProjectOpen([item]), true);
  });

test("a player's no to a proposal holds", async () => {
  const cancel = async (status, player) => {
    const item = { id: 0, text: "move the fountain", status };
    setGlobalContext({ team: { get: () => null }, todo: { find: () => item,
      update: (_, change) => Object.assign(item, change) } });
    await dialogueMethods.todoTask.call({ name: "Qwen", say: async () => {} },
      { message: "todo cancel #0", player });
    return item;
  };
  const refused = await cancel("proposed", "Steve");
  assert.deepEqual([refused.status, refused.refused], ["cancelled", true]);
  assert.deepEqual(await applied([refused],
    { propose: [{ task: "move the fountain" }] }),
  ["cancelled move the fountain"]);
  assert.equal((await cancel("open", "Steve")).refused, undefined);
  assert.equal((await cancel("proposed")).refused, undefined);
});

test("review() drops what was given up today, leaving its slot, and says so",
  async () => {
    const old = { text: "build a mill", status: "abandoned",
      finished: new Date().toISOString() };
    assert.deepEqual(await applied([old], { propose: [old.text,
      "build a pier", "build a well"].map((task) => ({ task })) },
    undefined, null, [{ task: old.text }]),
    ["abandoned build a mill", "open build a pier",
      "proposed build a well"]);
    assert.match(asked.at(-1).user, /"abandonedToday":\["#0 build a mill \(\)/);
  });

test("only a player starts a queued project early", async () => {
  const item = { id: 5, text: "build a lighthouse", status: "proposed" };
  setGlobalContext({ todo: { find: () => item,
    update: () => assert.fail("started") } });
  const said = [];
  await dialogueMethods.todoTask.call({ say: async (text) => said.push(text) },
    { message: "approve #5" });
  assert.match(said.join(), /Only a player can start/);
});

test("any NPC tells what waits in the mayor's queue", async () => {
  const ask = async (items) => {
    const said = [];
    setGlobalContext({ todo: { data: { items } },
      behaviors: { humans: { operators: ["Steve"] } } });
    await dialogueMethods._doHandleRequest.call(
      { say: async (text) => said.push(text) }, "Steve", "list the proposals");
    return said.join();
  };
  assert.match(await ask([{ id: 5, text: "build a pier", status: "proposed" },
    { id: 6, text: "fish", status: "open" }]),
  /^Next in the mayor's queue: #5 build a pier\. They start one at a time/);
  assert.equal(await ask([]), "The mayor's project queue is empty.");
});

test("review() starts nothing while no helper is online", async () => {
  assert.deepEqual(await applied(
    [{ text: "build a bakery", status: "proposed" }],
    { propose: [{ task: "build a lighthouse" }] }, []),
  ["proposed build a bakery", "proposed build a lighthouse"]);
});

test("review() asks the players before a teardown and never assigns a "
  + "queued project", async () => {
  const said = [];
  assert.deepEqual(await applied([
    { text: "build a port", status: "working", mayorApproved: true },
    { text: "build a bakery", status: "proposed" }],
  { assign: forQwen("move the fountain", "build a bakery"),
    propose: [{ task: "reroute the market street" }] }, ["Qwen"], said),
  ["working build a port", "proposed build a bakery",
    "proposed reroute the market street", "proposed move the fountain"]);
  assert.match(said.join(), /May we\? #2 reroute the market street; #3 move /);
  assert.doesNotMatch(said.join(), /May we\?[^.]*bakery/);
  // the model's answer may have no list of proposals
  assert.deepEqual(await applied([], { assign: forQwen("move the fountain"),
    propose: "none" }), ["proposed move the fountain"]);
  // with nothing else on it does not start either
  assert.deepEqual(await applied([],
    { propose: [{ task: "reroute the market street" }] }),
  ["proposed reroute the market street"]);
  // also when it is that project's turn
  assert.deepEqual(await applied([
    { text: "build a bakery at 5 6", status: "proposed" }],
  { assign: forQwen("build a bakery") }), ["open build a bakery at 5 6"]);
});

test("review() has what the mayor saw on the map and a rule, if anything",
  async () => {
    const mapView = { ideas: async () => "the port: plant trees" };
    const { system, user } = await prompt({ mapView });
    assert.match(user, /"mapIdeas":"the port: plant trees"/);
    assert.match(system, /- THE CITY FROM ABOVE: "mapIdeas" is/);
    for (const town of [{}, { mapView: { ideas: async () => "" } }]) {
      assert.doesNotMatch(Object.values(await prompt(town)).join(),
        /mapIdeas/);
    }
  });

test("the mayor looks at the map with the boss's model, else its own",
  async () => {
    const seen = [];
    const mapView = { ideas: async (llm, config, style) => {
      seen.push([llm.model, config, style]);
      return "";
    } };
    for (const boss of [{ model: "boss" }, undefined]) {
      await prompt({ mapView,
        behaviors: { boss, mapView: "views", cityStyle: "London" } });
    }
    assert.deepEqual(seen, [["boss", "views", "London"],
      ["own", "views", "London"]]);
  });

test("review() tells the mayor to approve every build itself", async () => {
  const { system } = await prompt();
  assert.match(system, /YOU APPROVE EVERY NEW BUILD, inside or outside/);
  assert.doesNotMatch(system, /DaddyAbe79 approves|needs? the player's OK/);
});

test("review() tells the players what comes next and asks for no OK",
  async () => {
    const said = [];
    await applied([], { summary: "All is well.", assign: forQwen("fish"),
      propose: [{ task: "build a pier" }, { task: "build a mill" }] },
    ["Qwen"], said);
    assert.deepEqual(said, ["Team check-in: All is well. Jobs: Qwen: fish; "
      + "Qwen: build a pier. Planned after that: build a mill."]);
  });

test("review() audits the routine reports since the last audit", async () => {
  const sinces = [], added = [], said = [], data = {};
  const town = (reports) => ({ buildResearch: { turn: async () => [] },
    routineLog: { digest: (since) => { sinces.push(since); return reports; },
      add: (who, text) => added.push(`${who} ${text}`) },
    news: { historyText: () => "", data, save: () => {} },
    team: { humans: () => ["Steve"], addWork: () => {}, online: () => [],
      recentWork: () => "", work: { entries: [] } } });
  const start = Date.now();
  const { system, user } = await prompt(town(["9x Mistral: planted 0 flowers"]),
    JSON.stringify({ summary: "Hi.", audit: [null, " ", { who: "Qwen" },
      " Mistral plants nothing", "b".repeat(200), "c", "d"] }), said);
  assert.match(system, /, "audit": \["<finding>"\]\}\. [^]*\n- AUDIT: "Rout/);
  assert.match(user, /\nRoutine reports: \["9x Mistral: planted 0 flowers"\]$/);
  const findings = ["Mistral plants nothing", "b".repeat(160), "c"];
  assert.deepEqual(added, findings.map((text) => `Gemini audit: ${text}`));
  assert.deepEqual(data.reviews.map(({ audit }) => audit), [findings]);
  assert.deepEqual(said,
    [`Team check-in: Hi. Log audit: ${findings.join("; ")}.`]);
  await prompt(town(["1x Qwen: Hi"]), JSON.stringify({ audit: "?" }), said);
  const none = await prompt(town([]), JSON.stringify({ audit: ["?"] }), said);
  assert.doesNotMatch(none.system + none.user, /audit|Routine reports/i);
  assert.deepEqual(said.slice(1), ["Team check-in: ", "Team check-in: "]);
  assert.equal(data.reviews.length, 3);
  const [{ at, auditedAt }, second] = data.reviews;
  assert.ok(start <= auditedAt && auditedAt <= Date.parse(at));
  assert.deepEqual(sinces, [0, auditedAt, second.auditedAt]);
});

test("review() leaves what is reported while it thinks to the next audit",
  async () => {
    const data = {}, real = Date.now;
    let now = real();
    Date.now = () => now;
    try {
      await prompt({ buildResearch: { turn: async () => [] },
        // the model takes a minute
        routineLog: { digest: () => { now += 60000; return []; } },
        news: { historyText: () => "", data, save: () => {} },
        team: { humans: () => [], addWork: () => {}, online: () => [],
          recentWork: () => "", work: { entries: [] } } }, "{}");
      assert.deepEqual(data.reviews.map(({ auditedAt }) => auditedAt),
        [now - 60000]);
    } finally { Date.now = real; }
  });

test("review() makes rules for all of how the jobs went", async () => {
  const lessons = new Lessons(null, "mock"), said = [];
  lessons.addRule({ text: "When it rains, stay inside.", by: "Gemini" });
  const town = { lessons, buildResearch: { turn: async () => [] },
    news: { historyText: () => "", data: {}, save: () => {} },
    team: { humans: () => ["Steve"], addWork: () => {}, online: () => [],
      recentWork: () => "", work: { entries: [] } } };
  const { system, user } = await prompt(town, JSON.stringify({ summary: "Hi.",
    rules: [7, "When it is night, do not mine.", "When late, run."] }), said);
  assert.match(system, /"rules": \["<When [^]*\n- RULES: look/);
  assert.match(system, /no temporary blocks/);
  assert.match(user, /"rules":"- When it rains, stay inside\."/);
  assert.equal(lessons.rulesText(), "- When it rains, stay inside.\n"
    + "- When it is night, do not mine.");
  assert.deepEqual(said,
    ["Team check-in: Hi. From now on: When it is night, do not mine."]);
  await prompt(town, JSON.stringify({ summary: "Hi.", rules: "?" }), said);
  assert.equal(said[1], "Team check-in: Hi.");
});
