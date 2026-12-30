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
const record = (name, check) => ({ name, test: { check } });

function world(t, records) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "machines-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "machines.json");
  const stateFile = path.join(dir, "machine_tests.json");
  const contents = JSON.stringify(records, null, 2);
  fs.writeFileSync(file, contents);
  const sent = [];
  const rcon = async (command) => {
    sent.push(command);
    return command.includes("fail_block") ? "Test failed" : "Test passed";
  };
  return { file, stateFile, contents, sent, io: { rcon } };
}

async function call(t, records, rcon) {
  const context = world(t, records);
  const result = await machines.checkAll(
    rcon ? { rcon } : context.io, context.file, context.stateFile);
  assert.equal(fs.readFileSync(context.file, "utf8"), context.contents,
    "machines.json is only read");
  return { ...context, result,
    state: fs.existsSync(context.stateFile)
      ? JSON.parse(fs.readFileSync(context.stateFile, "utf8")) : null };
}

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

test("and-joined parts run separately; every part must pass", async (t) => {
  const mixed = "execute if block 3 3 3 minecraft:fail_block"
    + " and execute if block 4 4 4 minecraft:stone";
  const { sent, result, state } = await call(t, [
    record("good pair", PAIR), record("mixed pair", mixed)]);
  assert.deepEqual(sent, [
    "execute if block 1 1 1 minecraft:air", SECOND_STONE,
    "execute if block 3 3 3 minecraft:fail_block",
    "execute if block 4 4 4 minecraft:stone"]);
  assert.deepEqual([result.failures.map((machine) => machine.name),
    state["good pair"].result,
    state["mixed pair"].notes],
    [["mixed pair"], "pass", "Test failed Test passed"]);
  assert.equal(result.failures[0].lastTest.result, "fail");
  assert.match(result.failures[0].lastTest.at,
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test("refuses non-execute-if and mutating checks", async (t) => {
  const records = [
    record("refused", "setblock 1 1 1 minecraft:stone"),
    { name: "no test", kind: "gate", box: [0, 0, 0, 1, 0, 1] },
  ];
  const { sent, result, state } = await call(t, records);
  assert.equal(sent.length, 0, "no refused check reached rcon");
  assert.deepEqual(result.failures.map((machine) => machine.name),
    ["refused", "no test"]);
  assert.match(state["refused"].notes, /refused/);
  assert.match(state["no test"].notes, /\(none\)/);
  assert.equal(result.failures[0].lastTest.result, "fail");
});

test("classifies single-part replies", async (t) => {
  const cases = [ // [reply, result, isFailure]
    ["Test passed", "pass", false], ["Test failed", "fail", true],
    ["  Test passed  ", "pass", false],
    ["That position is not loaded", "unloaded", false],
    ["", "unknown", false], ["some other text", "unknown", false],
    ["Unknown block type 'minecraft:passed_lamp'", "unknown", false],
    [null, "unknown", false], [42, "unknown", false],
    [{ toString: () => "Test passed" }, "unknown", false]];
  for (const [reply, want, isFailure] of cases) {
    const { result, state } = await call(t, [
      record("target", STONE), record("control", SECOND_STONE)],
      async (command) => command.includes("1 1 1") ? reply : "Test passed");
    assert.deepEqual([state.target.result, result.failures.length],
      [want, isFailure ? 1 : 0], `reply ${String(reply)}`);
    if (reply === "  Test passed  ")
      assert.equal(state.target.notes, "Test passed");
    if (reply === null) assert.equal(state.target.notes, "");
  }
});

test("and-joined precedence and rcon errors keep fail and unloaded",
  async (t) => {
  const cases = [ // [part 1, part 2, result, isFailure]
    ["Test failed", "That position is not loaded", "fail", true],
    ["Test failed", null, "fail", true],
    ["That position is not loaded", "Test failed", "unloaded", false],
    [null, "That position is not loaded", "unloaded", false],
    ["Test failed", "Test passed", "fail", true],
    ["Test failed", "THROW", "fail", true],
    ["Test passed", "THROW", "unknown", false]];
  let sentParts = [];
  for (const [first, second, want, isFailure] of cases) {
    sentParts = [];
    const { result, state } = await call(t, [record("pair", PAIR)],
      async (command) => {
        sentParts.push(command);
        if (command.includes("1 1 1")) return first;
        if (second === "THROW") throw new Error("deadline passed");
        return second;
      });
    assert.equal(sentParts.length, /not loaded/.test(first) ? 1 : 2,
      "only an unloaded part ends the check");
    assert.deepEqual([state.pair.result, result.failures.length],
      [want, isFailure ? 1 : 0], `parts ${String(first)} / ${String(second)}`);
    if (second === "THROW")
      assert.match(state.pair.notes, /rcon error: deadline passed/);
    if (second === null && first !== null)
      assert.equal(state.pair.notes, first);
  }
  sentParts = [];
  const thrown = await call(t, [record("pair", PAIR), record("control", STONE)],
    async (command) => {
      sentParts.push(command);
      if (command.includes("minecraft:air")) throw new Error("deadline passed");
      return "Test passed";
    });
  assert.deepEqual([sentParts.length, thrown.result.failures.length,
    thrown.state.pair.result], [2, 0, "unknown"]);
  assert.match(thrown.state.pair.notes, /rcon error: deadline passed/);
});

test("dead replies are rconDown, unwritten", async (t) => {
  const dead = [async () => null, async () => "", async () => "   ",
    async () => { throw new Error("connection refused"); }];
  for (const rcon of dead) {
    const { result, state } = await call(t,
      [record("a", STONE), record("b", SECOND_STONE)], rcon);
    assert.deepEqual([result, state], [{ rconDown: true }, null],
      "no state file written");
  }
});

test("skips null checks; merges into an existing state file", async (t) => {
  const { sent, result, state } = await call(t, [
    record("greenhouse", null), record("egg hatchery", null),
    record("good gate", STONE)]);
  assert.deepEqual([[result.checked, result.skipped], sent.length],
    [[1, 2], 1]);
  assert.deepEqual(Object.keys(state), ["good gate"]);
  const allNull = await call(t, [record("greenhouse", null)]);
  assert.deepEqual([allNull.result, allNull.state],
    [{ checked: 0, failures: [], skipped: 1 }, null],
    "nothing checked, nothing written");
  const context = world(t, [record("good gate", STONE)]);
  const previous = { "old machine": { at: "2026-01-01T00:00:00.000Z",
    result: "fail", notes: "old" } };
  fs.writeFileSync(context.stateFile, JSON.stringify(previous));
  await machines.checkAll(context.io, context.file, context.stateFile);
  const merged = JSON.parse(fs.readFileSync(context.stateFile, "utf8"));
  assert.deepEqual([merged["old machine"], merged["good gate"].result],
    [previous["old machine"], "pass"]);
  for (const contents of ["[\"stale\"]", "\"corrupt\"", "42", "null"]) {
    const fresh = world(t, [record("good gate", STONE)]);
    fs.writeFileSync(fresh.stateFile, contents);
    await machines.checkAll(fresh.io, fresh.file, fresh.stateFile);
    const written = JSON.parse(fs.readFileSync(fresh.stateFile, "utf8"));
    assert.deepEqual(Object.keys(written), ["good gate"],
      `previous state file: ${contents}`);
  }
});

test("leaves a bad file alone", async (t) => {
  const context = world(t, []);
  for (const contents of ["{not json", "{}", "[ ]"]) {
    fs.writeFileSync(context.file, contents);
    assert.deepEqual(await machines.checkAll(
      context.io, context.file, context.stateFile),
      { checked: 0, failures: [], skipped: 0 });
    assert.equal(fs.readFileSync(context.file, "utf8"), contents);
  }
  assert.deepEqual([context.sent.length, fs.existsSync(context.stateFile)],
    [0, false]);
});
