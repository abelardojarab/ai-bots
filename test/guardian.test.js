const test = require("node:test"), assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { chooseHero, defendPlayer, skipWhileRunning }
  = require("../lib/npc/guardian");

// the walk's 45 s time limit must not hold the test process open
test.beforeEach((context) =>
  context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1e6 }));

const at = (x) => ({ x, y: 64, z: 0,
  distanceTo: (other) => Math.abs(x - other.x) });
const mob = (name, x, more) =>
  ({ type: "mob", name, position: at(x), ...more });

// Returns a hero at x=`x` that logs what it does into `did`; the mobs are
// searched in the order of `mobs`, and the player stands at x=`player`.
function setup({ mobs = [], player = 10, busy, pvp = {}, x = 0,
  did = [] } = {}) {
  const note = (what) => async (arg) => did.push(`${what} ${arg?.name ?? arg}`);
  const hero = { busy: busy && { label: busy }, say: note("say"),
    walkRoute: note("walk"), shootUntilDead: note("bow"),
    swordUntilDead: note("sword"), equip: note("equip"),
    bot: { pvp, entity: { position: at(x) }, players: {},
      nearestEntity: (match) => mobs.find(match) } };
  const watcher = { busy: { label: "building" },
    bot: { players: player === null ? {}
    : { Kid: { entity: { position: at(player) } } } } };
  const run = (online = [hero, watcher]) => defendPlayer({ online,
    player: "Kid", found: ["#minecraft:undead", "minecraft:cave_spider"],
    rcon: async (command) => did.push(command.split(" ")[4]) });
  return { did, hero, run };
}
const words = ({ did }) => did.map((line) => line.split(" ")[0]);

test("the hero promises, walks, swords, empties its hand, sweeps", async () => {
  const round = setup({ mobs: [mob("husk", 5)] });
  await round.run();
  assert.deepEqual(words(round),
    ["say", "walk", "sword", "equip", "playsound"]);
  assert.equal(round.did[0], "say Watch out, Kid! undead monster and "
    + "cave spider nearby - I'm coming!");
  assert.equal(round.did[3], "equip air");
});

test("a creeper is shot, the hand emptied, no sweep sounds", async () => {
  const round = setup({ mobs: [mob("creeper", 5)] });
  await round.run();
  assert.deepEqual(words(round), ["say", "walk", "bow", "equip"]);
});

test("only a live hostile within 16 blocks is fought", async () => {
  const round = setup({ mobs: [mob("villager", 1), mob("enderman", 2),
    mob("zombie", 3, { isValid: false }), mob("zombie", 4, { type: "player" }),
    mob("zombie", 17), mob(undefined, 5), mob("stray", 16)] });
  await round.run();
  assert.equal(words(round).length, 5);
  assert.equal(round.did[2], "sword stray");
});

test("a far or unseen player, an unarmed hero or a builder's "
  + "gets only a warning", async () => {
  for (const options of [{ player: 49 }, { player: null }, { pvp: null },
    { busy: "building a barn" }, { busy: "design" }, { busy: "planting" },
    { busy: "undo" }]) {
    const round = setup({ mobs: [mob("husk", 5)], ...options });
    await round.run();
    assert.deepEqual(words(round), ["say"]);
    assert.doesNotMatch(round.did[0], /coming/);
  }
});

test("a hero comes from 48 blocks and warns once a minute", async (context) => {
  const round = setup({ player: 48 });
  await round.run();
  context.mock.timers.tick(60000);
  await round.run();
  assert.deepEqual(words(round), ["say", "walk", "walk"]);
  context.mock.timers.tick(1);
  await round.run();
  assert.deepEqual(words(round).slice(3), ["say", "walk"]);
});

test("a hero gone during the walk does not fight", async () => {
  const gone = setup({ mobs: [mob("husk", 5)] });
  gone.hero.walkRoute = async () => { gone.hero.bot.entity = null; };
  await gone.run();
  assert.deepEqual(words(gone), ["say"]);
});

// bot.entity is gone once the bot disconnects: an armed NPC with no body
// counts as unable to come, and the round does not crash on it.
test("an armed NPC whose body is gone cannot come and does "
  + "not crash", async () => {
  const did = [];
  const noBody = { busy: { label: "idle" }, say: async (line) => did.push(line),
    bot: { pvp: {}, entity: null, players: { Kid:
      { entity: { position: at(10) } } } } };
  await defendPlayer({ online: [noBody], player: "Kid",
    found: ["#minecraft:undead"], rcon: async () => assert.fail("no rcon") });
  assert.equal(did.length, 1);
  assert.doesNotMatch(did[0], /coming/);
});

// every bot may be gone by the time the loop's async work resolves
test("no one online ends the round before anything is said "
  + "or walked", async () => {
  await defendPlayer({ online: [], player: "Kid",
    found: ["#minecraft:undead"], rcon: async () => assert.fail("no rcon") });
});

test("a failed warning or walk still leads to the fight", async (context) => {
  for (const walk of [async () => { throw new Error("no path"); },
    () => new Promise(() => {})]) {
    const round = setup({ mobs: [mob("husk", 5)] });
    round.hero.say = async () => { throw new Error("muted"); };
    round.hero.walkRoute = walk;
    const running = round.run();
    context.mock.timers.tick(45000);
    await running;
    assert.deepEqual(words(round), ["sword", "equip", "playsound"]);
  }
});

test("a fight that fails still empties the hand", async () => {
  const round = setup({ mobs: [mob("husk", 5)] });
  round.hero.swordUntilDead = async () => { throw new Error("left"); };
  await assert.rejects(round.run(), /left/);
  assert.deepEqual(words(round), ["say", "walk", "equip"]);
  assert.equal(round.did.at(-1), "equip air");
});

test("a near NPC is sent rather than a far one listed first", async () => {
  const far = setup({ x: -60 });
  const near = setup({ did: far.did, mobs: [mob("husk", 5)] });
  near.hero.walkRoute = async () => far.did.push("near");
  await far.run([far.hero, near.hero,
    { bot: { players: { Kid: { entity: { position: at(10) } } } } }]);
  assert.deepEqual(words(far), ["say", "near", "sword", "equip", "playsound"]);
});

test("the hero prefers the free, awake, near one, and an "
  + "empty list sends none", () => {
  const npc = (label, x) => ({ busy: { label },
    bot: { pvp: {}, entity: { position: at(x) } } });
  const builder = npc("building", 0), sleeper = npc("sleeping", 0);
  const free = npc("idle", 0), far = npc("idle", 99);
  assert.equal(chooseHero([builder, sleeper, free]), free);
  assert.equal(chooseHero([builder, sleeper]), sleeper);
  assert.equal(chooseHero([builder]), builder);
  assert.equal(chooseHero([sleeper, free], at(0)), free);
  assert.equal(chooseHero([far, sleeper], at(0)), sleeper);
  assert.equal(chooseHero([]), undefined);
});

test("a round still going is not started again; a finished "
  + "or failed one is followed by the next", async () => {
  let runs = 0, fail, settle;
  const round = skipWhileRunning(() => {
    runs++;
    return new Promise((resolve, reject) =>
      { fail = reject; settle = resolve; });
  });
  const first = round();
  await round();
  assert.equal(runs, 1);
  settle();
  await first;
  const second = round();
  assert.equal(runs, 2);
  fail(new Error("lost"));
  await assert.rejects(second, /lost/);
  const third = round();
  assert.equal(runs, 3);
  settle();
  await third;
});

// bots.js connects to the server when loaded, so its wiring is read as text.
test("the guardian loop defends players and deletes no mob", () => {
  const loop = readFileSync(require.resolve("../bots.js"), "utf8")
    .split("// Guardian loop")[1].split("module.exports")[0];
  assert.match(loop, /skipWhileRunning/);
  assert.match(loop, /guardian\.defendPlayer\(/);
  assert.doesNotMatch(loop, /kill @e|run tp /);
});
