const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const machines = require("../lib/machines");

const STONE = "execute if block 1 1 1 minecraft:stone";
const PAIR = "execute if block 1 1 1 minecraft:air"
  + " and execute if block 2 2 2 minecraft:stone";
const SECOND_STONE = "execute if block 2 2 2 minecraft:stone";

function writeMachinesFile(t, contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "machines-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "machines.json");
  if (contents !== null) fs.writeFileSync(file, contents);
  return file;
}

test("load returns parsed JSON as-is, or null for missing or bad files",
  (t) => {
  const file = writeMachinesFile(t,
    JSON.stringify([{ name: "good gate" }], null, 2));
  assert.deepEqual(machines.load(file), [{ name: "good gate" }]);
  assert.equal(machines.load(writeMachinesFile(t, null)), null);
  assert.equal(machines.load(writeMachinesFile(t, "{not json")), null);
  assert.deepEqual(machines.load(writeMachinesFile(t, "{}")), {});
  assert.equal(machines.load(writeMachinesFile(t, "42")), 42);
  assert.equal(machines.load(writeMachinesFile(t, "\"text\"")), "text");
  assert.deepEqual(machines.load(writeMachinesFile(t, "[]")), []);
});

test("load() with no argument reads the repo-root machines.json", () => {
  const expected = JSON.parse(fs.readFileSync(
    path.join(__dirname, "..", "machines.json"), "utf8"));
  const defaulted = machines.load();
  assert.ok(Array.isArray(defaulted), "default path is machines.json");
  assert.ok(defaulted.length > 0, "checked-in machines.json is not empty");
  assert.deepEqual(defaulted, expected,
    "no argument uses the repo-root machines.json");
});

test("parseCheck splits on and, trims, and accepts printable-ASCII "
  + "read-only execute if/unless chains with integer coordinates "
  + "and extra spaces", () => {
  const conditions = [
    "block -1 -2 -3 minecraft:stone", "blocks 0 0 0 1 1 1 0 0 0 all",
    "blocks 0 0 0 1 1 1 0 0 0 masked", "entity @e[type=villager]",
    "loaded -10 64 20", "biome -10 64 20 minecraft:plains",
    "dimension minecraft:overworld", "predicate town:loaded",
    "items entity @p inventory minecraft:apple",
    "items block 1 2 3 container minecraft:apple",
    "score @p points matches 1..10", "score @p points > @r points",
    "data block 1 2 3 Items", "unless block 1 1 1 minecraft:air",
    "if block 1 1 1 minecraft:air if block 2 2 2 minecraft:stone",
    "if block 1 1 1 minecraft:air   if block 2 2 2 minecraft:stone"];
  const checks = conditions.map((condition) =>
    /^(if|unless) /.test(condition)
      ? `execute ${condition}` : `execute if ${condition}`);
  assert.deepEqual(checks.map((check) => machines.parseCheck(check)),
    checks.map((check) => [check]));
  assert.deepEqual(machines.parseCheck(PAIR), [
    "execute if block 1 1 1 minecraft:air", SECOND_STONE]);
  assert.deepEqual(machines.parseCheck(`  ${STONE}  `), [STONE]);
  assert.deepEqual(
    machines.parseCheck("execute   if  block 1 1 1 minecraft:stone"),
    ["execute   if  block 1 1 1 minecraft:stone"]);
  assert.deepEqual(machines.parseCheck(
    "execute if block 1 1 1 minecraft:air"
    + "  and  execute if block 2 2 2 minecraft:stone"),
    ["execute if block 1 1 1 minecraft:air", SECOND_STONE]);
});

test("parseCheck refuses anything but printable-ASCII read-only "
  + "execute if/unless chains", () => {
  const suffixes = [
    " run setblock 2 2 2 stone", " store result block 2 2 2 x",
    " summon minecraft:tnt", "\nsetblock 2 2 2 stone", "\n", "\x00",
    " and setblock 2 2 2 stone"];
  const bad = ["setblock 1 1 1 minecraft:stone", 42, undefined, null, "",
    "\n", "   ", STONE + "\x7f", STONE + "\u00e9",
    STONE + "\u2028", STONE + "\x85",
    ...suffixes.map((suffix) => STONE + suffix),
    "execute run setblock 1 1 1 stone",
    "execute if block ~ ~ ~ minecraft:stone",
    "execute if block 1.5 1 1 minecraft:stone",
    "execute if blocks 0 0 0 1 1 1 0 0 0 anything",
    "execute if score @p points invalid 1..10",
    "execute if function myfunction:do",
    "execute summon minecraft:tnt if block 1 1 1 minecraft:stone",
    "execute as @a if block 1 1 1 minecraft:stone",
    "execute store result block 1 1 1 x if block 2 2 2 minecraft:stone",
    "execute if score @p points matches 1 run",
    "execute if score @p points badop @r points",
    STONE + " if function myfunction:do",
    STONE + " if block 2 2 2 minecraft:stone run setblock 3 3 3 stone",
    "say hi execute if block 1 1 1 minecraft:stone",
    STONE + "\u2028 if block 2 2 2 minecraft:stone",
    "execute if loaded 1 2", "execute if dimension minecraft:overworld extra",
    "execute if data block 1 2 3", "execute if items block 1 2 3 container",
    "execute if blocks 0 0 0 1 1 1 0 0 0",
    "execute if block 1 1 1 fooif block 2 2 2 minecraft:stone",
    "execute if block 1 1 1 minecraft:stone and",
    "Execute if block 1 1 1 minecraft:stone"];
  for (const check of bad) assert.equal(machines.parseCheck(check), null,
    `check ${String(check)}`);
  const shapes = [
    "block 1 1 1 minecraft:stone", "blocks 0 0 0 1 1 1 0 0 0 all",
    "entity @e", "loaded 1 2 3", "biome 1 2 3 minecraft:plains",
    "dimension minecraft:overworld", "predicate town:loaded",
    "items entity @p inventory minecraft:apple",
    "items block 1 2 3 container minecraft:apple",
    "score @p points matches 1..10", "score @p points > @r points",
    "data block 1 2 3 Items"];
  for (const shape of shapes) {
    assert.equal(machines.parseCheck(`execute if ${shape} run kill @e`),
      null, `no suffix after ${shape}`);
    assert.equal(machines.parseCheck(`execute if extra ${shape}`),
      null, `no prefix before ${shape}`);
  }
});

test("checked-in machines.json records have name, kind, a 6-integer "
  + "box, and a check that is null or parseCheck-accepted", () => {
  const data = machines.load();
  assert.ok(Array.isArray(data), "machines.json is an array");
  assert.ok(data.length > 0, "machines.json is not empty");
  for (const machine of data) {
    assert.equal(typeof machine.name, "string", "name is a string");
    assert.ok(machine.name.length > 0, "name is non-empty");
    assert.equal(typeof machine.kind, "string", `kind for ${machine.name}`);
    assert.ok(machine.kind.length > 0, `kind non-empty for ${machine.name}`);
    assert.equal(machine.box.length, 6,
      `box has 6 numbers for ${machine.name}`);
    assert.ok(machine.box.every((n) => Number.isInteger(n)),
      `box numbers are integers for ${machine.name}`);
    const check = machine.test?.check;
    assert.ok(check === null || typeof check === "string",
      `check is null or a string for ${machine.name}`);
    if (check !== null)
      assert.notEqual(machines.parseCheck(check), null,
        `check accepted for ${machine.name}`);
  }
});
