// NightWatch against a stub server: lib/core.js needs the live secrets, so
// a stub takes its place in the module cache.
const test = require("node:test");
const assert = require("node:assert/strict");

require.cache[require.resolve("../lib/core")] = { exports: { log() {} } };
const { NightWatch } = require("../lib/nightwatch");

const RULE = "players_sleeping_percentage";
// A watch on a server with these sleep timers by player, and the rules it
// sets. The replies are those of the live server.
function watched(timers) {
  const rules = [];
  const watch = new NightWatch(async (command) => {
    const [, share] = command
      .match(/^gamerule players_sleeping_percentage (\d+)$/) ?? [];
    if (share) {
      rules.push(+share);
      return `Gamerule ${RULE} is now set to: ${share}`;
    }
    const [, name] = command.match(/^data get entity (\S+) SleepTimer$/);
    return name in timers
      ? `${name} has the following entity data: ${timers[name]}s`
      : "No entity was found";
  });
  return { watch, rules, timers };
}

test("the night stays while one player is awake, and is skipped once all "
  + "of them sleep; the rule is set only when it changes", async () => {
  const { watch, rules, timers } = watched({ Abe: 0, Tardy: 40 });
  await watch.tick(["Abe", "Tardy"]);
  await watch.tick(["Abe", "Tardy"]);
  assert.deepEqual(rules, [100]);
  timers.Abe = 5;
  await watch.tick(["Abe", "Tardy"]);
  assert.deepEqual(rules, [100, 1]);
});

test("BotBuilder does not count", async () => {
  const { watch, rules } = watched({ Abe: 30, BotBuilder: 0 });
  await watch.tick(["BotBuilder", "Abe"]);
  await watch.tick(["BotBuilder"]);
  assert.deepEqual(rules, [1, 50]);
});

test("a player who has just left does not count", async () => {
  const { watch, rules } = watched({ Abe: 30 });
  await watch.tick(["Gone", "Abe"]);
  await watch.tick(["Gone"]);
  assert.deepEqual(rules, [1, 50]);
});

test("on a reply it does not know it keeps the rule, and tries again",
  async () => {
    const { watch, rules } = watched({ Abe: 0 });
    const { rcon } = watch;
    for (const reply of ["Incorrect argument for command", undefined]) {
      watch.rcon = async () => reply;
      await assert.rejects(watch.tick(["Abe"]), /sleep of Abe/);
      await assert.rejects(watch.tick([]), /players_sleeping_percentage/);
    }
    watch.rcon = rcon;
    await watch.tick([]);
    assert.deepEqual(rules, [50]);
  });
