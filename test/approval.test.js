const test = require("node:test");
const assert = require("node:assert/strict");
const { spotOf, decide, playerAsked } = require("../lib/approval");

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
