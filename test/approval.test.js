const test = require("node:test");
const assert = require("node:assert/strict");
const { playerAsked, needsAnswer, fromQueue, isQueued, toPropose,
  asksForBuild, bigProjectOpen, withSpot } = require("../lib/approval");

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
