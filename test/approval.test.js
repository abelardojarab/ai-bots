const test = require("node:test");
const assert = require("node:assert/strict");
const { spotOf, decide, playerAsked, awaitingOK, toPropose,
  asksForBuild, bigProjectOpen } =
  require("../lib/approval");

const inside = (x, z) => x > -100 && x < 100 && z > -50 && z < 200;

test("the mayor approves builds inside the walls; the player approves builds outside them", () => {
  assert.equal(decide("build a bakery at -20 69 60", { x: -20, z: 60 }, inside), "mayor");
  assert.equal(decide("build a watchtower", { x: 400, z: 60 }, inside), "player");
  assert.equal(decide("build a watchtower", null, inside), "player");   // nowhere known: ask
});

test("mines, redstone machines and layered farms are the mayor's call anywhere", () => {
  assert.equal(decide("dig a branch mine at 500 12 500", { x: 500, z: 500 }, inside), "mayor");
  assert.equal(decide("build a redstone sorting machine", { x: 900, z: 0 }, inside), "mayor");
  assert.equal(decide("build a layered farm east of the river", { x: 300, z: 10 }, inside), "mayor");
});

test("tearing down, moving or rerouting always goes to the player", () => {
  assert.equal(decide("demolish the old tower", { x: 0, z: 0 }, inside), "player");
  assert.equal(decide("reroute the market street", { x: 0, z: 0 }, inside), "player");
});

test("a change to an existing building goes to the player, even a mine",
  () => {
    assert.equal(decide("add a bell tower", { x: 0, z: 0 }, inside, true),
      "player");
    assert.equal(decide("dig a branch mine", null, inside, true), "player");
  });

test("chores need no approval", () => {
  assert.equal(decide("check the lightning rods", null, inside), "none");
});

test("spotOf reads x and z from the item, the text, or a named place", () => {
  assert.deepEqual(spotOf({ x: 3, z: 4 }, "build a hut"), { x: 3, z: 4 });
  assert.deepEqual(spotOf({}, "build a hut at -20 69 60"), { x: -20, z: 60 });
  assert.deepEqual(spotOf({}, "build a hut near the plaza", () => ["plaza", { x: 1, z: 2 }]), { x: 1, z: 2 });
  assert.equal(spotOf({}, "build a hut"), null);
});

test("only a player's to-do item, not cancelled, is a player's ask", () => {
  const isNpc = (name) => ["Qwen", "Laguna"].includes(name);
  const item = (by, status = "open") => ({ by, status,
    text: "fix the stone cottage stairs" });
  const task = "demolish the stone cottage";
  assert.equal(playerAsked([item("Qwen")], task, isNpc), false);
  assert.equal(playerAsked([item("Laguna (boss)")], task, isNpc), false);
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

test("a task that repeats a proposal still waiting is awaiting the OK",
  () => {
    const text = "Add bay windows with white_concrete trim to the manor";
    const waits = (status, task) => awaitingOK([{ status, text }], task);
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
    assert.equal(awaitingOK([{ status: "proposed", text: `Please ${text}` }],
      "add BAY windows with white_con, now"), true);
    for (const blank of ["", "   "]) {
      assert.equal(waits("proposed", blank), false, `task "${blank}"`);
    }
  });

test("setting up a listed machine is approved, and started, like a build; "
  + "chores and other set-ups are not", () => {
  for (const name of ["iron golem farm", "copper golem sorter",
    "auto smelter", "sugar cane piston farm"]) {
    for (const verb of ["Build", "Set up", "install", "make"]) {
      const task = `${verb} the ${name}`;
      assert.equal(decide(task, { x: 500, z: 0 }, inside), "player");
      assert.equal(decide(task, { x: 0, z: 0 }, inside), "mayor");
      assert.equal(asksForBuild(task), true);
    }
  }
  for (const task of ["check the auto smelter", "set up a picnic"]) {
    assert.equal(decide(task, { x: 500, z: 0 }, inside), "none");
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

test("a task that extends a short waiting proposal is awaiting the OK",
  () => {
    const waits = (text, task) => awaitingOK([{ status: "proposed", text }],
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
