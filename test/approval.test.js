const test = require("node:test");
const assert = require("node:assert/strict");
const { playerAsked, needsAnswer, fromQueue, isQueued, sameJob, toPropose,
  asksForBuild, bigProjectOpen, withSpot, repeatsAbandoned,
  abandonedLines } = require("../lib/approval");

const isNpc = (name) => name === "Gemini";
const queued = (id, text) => ({ id, text, by: "Gemini (boss)",
  status: "proposed" });

test("tearing down, moving or rerouting needs an answer unless a player asked; "
  + "a new build or a repair never is", () => {
  const asked = [{ by: "Steve", status: "open", text: "fix the tower" }];
  for (const verb of ["demolish", "move", "reroute", "tear down", "remove",
    "destroy", "undo", "rebuild", "replace"]) {
    assert.equal(needsAnswer([], `${verb} the old tower`, isNpc), true, verb);
    assert.equal(needsAnswer(asked, `${verb} the old tower`, isNpc), false);
  }
  for (const task of ["build a watchtower at 400 70 60",
    "replace the missing torches", "replace broken fences",
    "replace any burnt lamp", "replace all missing signs"]) {
    assert.equal(needsAnswer([], task, isNpc), false, task);
  }
});

test("a task gets the mayor's spot unless it names x and then z", () => {
  for (const [task, x, z, text] of [
    ["build a mill", 0, -5, "build a mill at 0 -5"],
    ["build a mill at 0 -5", 0, -5, "build a mill at 0 -5"],
    ["build a mill at x 60, z 30", 60, 30, "build a mill at x 60, z 30"],
    ["build a 12-bed inn", 1, 2, "build a 12-bed inn at 1 2"],
    ["build a pier at -20 60", 20, 60, "build a pier at -20 60 at 20 60"],
    ["build 20 stalls", 20, 20, "build 20 stalls at 20 20"],
    ["build a mill", 5, undefined, "build a mill"],
    ["build a mill", undefined, 5, "build a mill"]]) {
    assert.equal(withSpot(task, { x, z }), text);
  }
});

test("the oldest queued project starts when no big one is on; a change to "
  + "what exists waits 3 days for an answer", () => {
  const now = Date.parse("2026-01-10T00:00:00Z");
  const reroute = (created) => ({ ...queued(1, "reroute the market street"),
    created });
  const others = [queued(2, "build a bakery"), queued(3, "build a mill")];
  const ids = (items) => {
    const { waiting, start } = fromQueue(items, isNpc, now);
    return [waiting.map(({ id }) => id), start?.id];
  };
  assert.deepEqual(ids([reroute("2026-01-07T00:00:01Z"), ...others]),
    [[1], 2]);
  assert.deepEqual(ids([reroute("2026-01-07T00:00:00Z"), ...others]),
    [[], 1]);
  assert.deepEqual(ids([reroute(undefined), ...others]), [[1], 2]);
  const busy = { id: 4, text: "build a port", status: "working",
    mayorApproved: true };
  assert.deepEqual(ids([...others, busy]), [[], undefined]);
  assert.deepEqual(fromQueue([{ ...busy, status: "done" }], isNpc),
    { waiting: [], start: null });
});

test("only a player's to-do item, not cancelled, is a player's ask", () => {
  const isNpc = (name) => ["Qwen", "Mistral"].includes(name);
  const item = (by, status = "open") => ({ by, status,
    text: "fix the stone cottage stairs" });
  const task = "demolish the stone cottage";
  assert.equal(playerAsked([item("Qwen")], task, isNpc), false);
  assert.equal(playerAsked([item("Mistral (boss)")], task, isNpc), false);
  assert.equal(playerAsked([item("Steve", "cancelled")], task, isNpc), false);
  assert.equal(playerAsked([item("Steve")], task, isNpc), true);
  assert.equal(playerAsked([item("Steve")], "demolish the barn", isNpc),
    false);
  for (const by of [undefined, "", " ", "(boss)", "(boss) ", "Qwen (boss) "]) {
    assert.equal(playerAsked([item(by)], task, isNpc), false, String(by));
  }
});

test("a player's ask matches on words of 5 letters or more, any case",
  () => {
    const asked = (text, task) => playerAsked([{ by: "Steve",
      status: "open", text }], task, () => false);
    assert.equal(asked("fix the shed", "move the shed"), false);
    assert.equal(asked("paint the barns", "move the BARNS"), true);
    assert.equal(asked("paint the BARNS", "move the barns"), true);
  });

test("a task that repeats a queued project is queued",
  () => {
    const text = "Add bay windows with white_concrete trim to the manor";
    const waits = (status, task) => isQueued([{ status, text }], task);
    assert.equal(waits("proposed", text), true);
    assert.equal(waits("proposed", text.toUpperCase()), true);
    assert.equal(waits("proposed", "add BAY windows with white_con, now"),
      true);
    assert.equal(waits("proposed", "add bay windows with white_co, now"),
      false);
    for (const status of ["open", "cancelled", "done"]) {
      assert.equal(waits(status, text), false, status);
    }
    assert.equal(waits("proposed", "build a bakery"), false);
    assert.equal(waits("proposed", "  ADD bay windows"), true);
    assert.equal(isQueued([{ status: "proposed", text: `Please ${text}` }],
      "add BAY windows with white_con, now"), true);
    for (const blank of ["", "   "]) {
      assert.equal(waits("proposed", blank), false, `task "${blank}"`);
    }
  });

test("a reworded job is the same job, one that only shares some words is "
  + "not", () => {
  // to-dos #1384 and #1391, #1402 and #1407 of 2026-12-25
  const golems = "Withdraw iron ingots from the storehouse, repair hurt "
    + "iron golems 3037 and c2f0, and verify indoor golems 978f, 2b88, and "
    + "cf01 stay outside in the open town square";
  assert.equal(sameJob(golems, "Take iron ingots from the storehouse, "
    + "repair hurt iron golems 3037 and c2f0, and escort indoor golems "
    + "978f, 2b88, and cf01 back out to the open town square."), true);
  const mining = "Go on a mining run at coal and iron depth to restock coal "
    + "and raw iron in the storehouse.";
  assert.equal(sameJob(mining, "Go on a mining run at coal and iron depth "
    + "and deposit the coal and raw iron in the storehouse"), true);
  // #1363 and #1392 share 6 of 8 key words, #1373 and #1386 6 of 9
  assert.equal(sameJob("go on a mining run at iron and coal depth to "
    + "restock the storehouse after Qwen's repeated stopped trips",
  "Go on a mining run at iron and coal elevation to restock coal and raw "
    + "iron in the storehouse."), true);
  assert.equal(sameJob("Bake bread from storehouse wheat until the "
    + "storehouse bread stock is back above 32 loaves.",
  "Bake bread and gather milk buckets, depositing both directly into the "
    + "main storehouse chest until stock reaches 32 bread"), false);
  assert.equal(sameJob("smelt", "inspect the auto smelter"), false);
  // four shared words are too few, five are enough
  assert.equal(sameJob("shear black sheep daily", "shear black sheep daily "
    + "behind the barn"), false);
  assert.equal(sameJob("shear eleven black sheep daily", "shear eleven black "
    + "sheep daily behind the barn"), true);
  // the same words around different jobs do not count, nor do parts of ids
  assert.equal(sameJob("take the seeds from the chest and plant them",
    "take the tools from the chest and mend them"), false);
  assert.equal(sameJob("free c2f0", "free cf20"), false);
  assert.equal(sameJob("free 2b", "free 2c"), false);
  assert.equal(sameJob("bake bread at -3 4", "Bake bread"), true);
  assert.equal(sameJob("add a lamp at -3 4", "add a lamp at 3 4"), false);
  assert.equal(sameJob("mend rows 10-20", "mend rows 10 20"), true);
  // many words in common do not make two spots or two golems one
  const fence = "repair the broken oak fence along the west wall";
  assert.equal(sameJob(`${fence} at 10 20`, `${fence} at 80 20`), false);
  assert.equal(sameJob(`${fence} at 10 20`, `${fence} soon`), true);
  assert.equal(sameJob(`${fence} at 10 20`, `${fence} around dusk today`),
    true);
  assert.equal(sameJob("bake fresh bread", "bake bread at 3 4"), false);
  assert.equal(sameJob("withdraw iron ingots and repair the hurt golem c2f0",
    "withdraw iron ingots and repair the hurt golem cf20"), false);
  assert.equal(sameJob("add a lamp at 3 4", "add a lamp at 30 40"), false);
  assert.equal(sameJob("add a lamp at 10 10", "add a lamp at 10 80"), false);
  assert.equal(sameJob("add a lamp at 10 20", "add a lamp at 20 10"), false);
  assert.equal(sameJob(`${fence} at 10 20`, `${fence} at 80 65 90`), false);
  for (const [one, other] of [["north", "south"], ["east", "west"],
    ["wheat", "carrots"], ["potatoes", "beetroot"]]) {
    const job = "mend and sweep the long garden path beside the";
    assert.equal(sameJob(`${job} ${one}`, `${job} ${other}`), false, one);
  }
  assert.equal(sameJob("", ""), false);
});

test("setting up a listed machine is started like a build; chores and "
  + "other set-ups are not", () => {
  for (const name of ["iron golem farm", "copper golem sorter",
    "auto smelter", "sugar cane piston farm"]) {
    for (const verb of ["Build", "Set up", "install", "make"]) {
      assert.equal(asksForBuild(`${verb} the ${name}`), true);
    }
  }
  for (const task of ["check the auto smelter", "set up a picnic"]) {
    assert.equal(asksForBuild(task), false);
  }
  assert.equal(asksForBuild("construct a shed"), true);
});

test("a review proposes the mayor's new ideas first, less a slot for a new "
  + "upgrade", () => {
  const ideas = [null, " ", "Build a bakery", "Add a mill", "Dig a well"]
    .map((task) => task && { task });
  const upgrades = [{ task: "Add bay windows", change: true }];
  const tasks = (...args) => toPropose(...args).map(({ task }) => task);
  assert.deepEqual(tasks(ideas, upgrades, [], 2),
    ["Build a bakery", "Add bay windows"]);
  assert.deepEqual(tasks(ideas, upgrades,
    ["now add bay windows", "build a bakery"], 2),
  ["Add a mill", "Dig a well"]);
  assert.deepEqual(tasks([], upgrades, [], 2), ["Add bay windows"]);
  for (const none of [0, -1]) {
    assert.deepEqual(tasks(ideas, upgrades, [], none), []);
  }
  const long = [{ task: `${"x".repeat(30)}y` }];
  assert.deepEqual(tasks(long, [], ["x".repeat(30)], 2), []);
  assert.equal(tasks(long, [], ["x".repeat(29)], 2).length, 1);
});

test("a task that extends a short queued project is queued",
  () => {
    const waits = (text, task) => isQueued([{ status: "proposed", text }],
      task);
    const short = " Add shutters to the manor ";
    assert.equal(waits(short, "add shutters to the manor with trapdoors"),
      true);
    assert.equal(waits(short, "add shutters to the barn"), false);
    assert.equal(waits(`${short}${"x".repeat(9)}`,
      "go add shutters to the manor xxxxyy"), true);
    assert.equal(waits(`${short}${"x".repeat(9)}`,
      "go add shutters to the manor xxxyy"), false);
    for (const blank of ["", "  "]) {
      assert.equal(waits(blank, "add shutters"), false, `text "${blank}"`);
    }
  });

test("a machine to build or what the mayor approved is a big project", () => {
  const open = (text, status = "open", mayorApproved = false) =>
    bigProjectOpen([{ text, status, mayorApproved }]);
  assert.deepEqual(["open", "working", "claimed", "done"].map((status) =>
    open("design a golem farm", status)), [true, true, true, false]);
  assert.equal(open("a new town hall", "open", true), true);
  for (const task of ["build a bakery", "harvest the golem farm",
    "build a shed near the golem farm"]) assert.equal(open(task), false);
});

test("a task that repeats a to-do abandoned in the last day is spotted; "
  + "the lines for the prompt are capped", () => {
  const now = Date.parse("2026-01-10T12:00:00Z");
  const gone = (id, text, finished, status = "abandoned") => ({ id, text,
    status, finished, notes: ["10:00 Mayor: No action can do it."] });
  const beef = "Gather raw beef from the cattle pen, cook 16 cooked_beef";
  const items = [gone(1, beef, "2026-01-10T06:00:00Z"),
    gone(2, "inspect the copper golem sorters", "2026-01-08T06:00:00Z"),
    gone(3, "build a mill", "2026-01-10T06:00:00Z", "done")];
  const repeats = (task) => repeatsAbandoned(items, task, now);
  assert.equal(
    repeats("gather raw beef from the cattle pen, then cook 16 beef"), true);
  assert.equal(
    repeats("From the cattle pen gather raw beef, cook 16 cooked_beef"),
    true, "reworded");
  assert.equal(repeats("inspect the copper golem sorters"), false, "too old");
  assert.equal(repeats("build a mill"), false, "not abandoned");
  assert.equal(repeats("plant wheat"), false);
  assert.deepEqual(abandonedLines(items, now),
    [`#1 ${beef} (Mayor: No action can do it.)`]);
  const many = Array.from({ length: 9 }, (_, i) =>
    gone(i + 10, "x".repeat(200), "2026-01-10T06:00:00Z"));
  const lines = abandonedLines(many, now);
  assert.equal(lines.length, 4, "the 600 character cap stops before a fifth");
  assert.ok(lines.join("").length <= 600);
});

test("abandonedLines lists the 5 latest given up, each with its last reason",
  () => {
    const now = Date.parse("2026-01-10T12:00:00Z");
    const gone = (id, hours, more) => ({ id, text: `job ${id}`,
      status: "abandoned",
      finished: new Date(now - hours * 3600000).toISOString(), ...more });
    const items = [gone(1, 1, { notes: ["09:00 old", "10:00 new"] }),
      gone(2, 3), gone(3, 2, { notes: [] }),
      gone(4, 0, { finished: undefined,
        updated: "2026-01-10T11:30:00Z",
        notes: [`10:00 ${"y".repeat(99)}`] }),
      gone(5, 4), gone(6, 5), gone(7, 0, { finished: undefined })];
    assert.deepEqual(abandonedLines(items, now), [
      `#4 job 4 (${"y".repeat(80)})`, "#1 job 1 (new)", "#3 job 3 ()",
      "#2 job 2 ()", "#5 job 5 ()"]);
    assert.deepEqual(abandonedLines([gone(8, 24)], now), []);
    assert.equal(abandonedLines([gone(9, 23.999)], now).length, 1);
  });
