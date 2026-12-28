const test = require("node:test");
const assert = require("node:assert/strict");
const { combatMethods, parsePositions, MELEE, RANGED, BED_BLOCKERS } =
  require("../lib/npc/combat");

test("parsePositions - reads every mob position from a /data get reply", () => {
  const reply = "Zombie has the following entity data: [1.5d, 69.0d, -3.25d]Zombie has the following entity data: [-40.0d, 70.5d, 12.0d]";
  assert.deepEqual(parsePositions(reply), [{ x: 1.5, y: 69, z: -3.25 }, { x: -40, y: 70.5, z: 12 }]);
  assert.deepEqual(parsePositions(""), []);
  assert.deepEqual(parsePositions(null), []);
});

test("creepers are fought from a distance, never with the sword", () => {
  assert.ok(RANGED.includes("creeper"));
  assert.ok(!MELEE.includes("creeper"));
});

// The fightNear tests run the real fightNear over a stubbed bot and stubbed
// combat methods: `types` is what hostilesInTown() reports, `live` is what
// the bot actually sees (defaults to types), `dies` decides each fight's
// outcome. The stub's nearestEntity returns the matching entity nearest to
// the bot, as mineflayer's does: a mob closer to the bot but outside the
// bed box would be picked if the predicate omitted inBedBox.
function fighter({ types, live = types, bot = true, cancel = false,
  dies = () => true } = {}) {
  const swung = [], shot = [], equipped = [];
  const seen = live.map((entry) => {
    const position = { x: entry.x, y: entry.y, z: entry.z };
    position.distanceTo = (other) => Math.hypot(position.x - other.x,
      position.y - other.y, position.z - other.z);
    return { name: entry.type, isValid: true, position };
  });
  const nearestEntity = (find) => {
    const candidates = seen.filter((entity) => find(entity));
    if (!candidates.length) return null;
    return candidates.reduce((best, entity) => entity.position
      .distanceTo(bed) < best.position.distanceTo(bed) ? entity : best);
  };
  const one = { ...combatMethods, name: "T", cancel,
    bot: bot ? { entity: { position: bed },
      nearestEntity } : null,
    hostilesInTown: async (wanted) => types.filter((entry) =>
      !wanted || wanted.includes(entry.type)),
    swordUntilDead: async (entity) => {
      swung.push(entity); return { killed: dies(entity) };
    },
    shootUntilDead: async (entity) => {
      shot.push(entity); return { killed: dies(entity) };
    },
    equip: async (item) => { equipped.push(item); } };
  return { one, swung, shot, equipped };
}
const mob = (type, x, y, z) => ({ type, x, y, z });
const bed = { x: 100, y: 69, z: -50 };

// Only the mobs in the box that keeps the villager out of its bed are
// fought, and the box is checked on the live entity's own position: the
// zombies at x 107 and x 92 sit on the box's x boundaries and are fought,
// the one at x 108 and the one at y 74 are not, and the enderman 15
// blocks below is never fought. The creeper gets the bow. max 6 is more
// than the mobs in the box, so the counts prove nothing outside was fought.
test("fightNear fights only the mobs in the bed box, boundary included",
  async () => {
    const { one, swung, shot, equipped } = fighter({
      types: [mob("zombie", 107, 69, -50), mob("zombie", 92, 69, -50),
        mob("zombie", 108, 69, -50), mob("zombie", 100, 74, -50),
        mob("enderman", 100, 54, -50), mob("creeper", 100, 69, -45)] });
    assert.equal(await one.fightNear(bed, { max: 6 }), 3);
    assert.deepEqual(swung.map((entity) => entity.position.x)
      .sort((a, b) => a - b), [92, 107]);
    assert.deepEqual(shot.map((entity) => entity.name), ["creeper"]);
    assert.ok(!swung.some((entity) => entity.name === "enderman"));
    assert.deepEqual(equipped, ["air"]);
  });

// The bed blockers beyond MELEE are fought too: enderman with the sword,
// phantom with the bow; enderman stays out of MELEE (the guardian).
test("fightNear fights the bed blockers MELEE does not list", async () => {
  const { one, swung, shot } = fighter({ types: [mob("enderman", 103, 69, -50),
    mob("phantom", 104, 72, -48)] });
  assert.equal(await one.fightNear(bed, { max: 3 }), 2);
  assert.deepEqual(swung.map((entity) => entity.name), ["enderman"]);
  assert.deepEqual(shot.map((entity) => entity.name), ["phantom"]);
  assert.ok(!MELEE.includes("enderman"));
});

// A type the server reported but the bot cannot see is skipped without
// using one of the `max`: the zombie in the bed box is fought with max 1.
test("fightNear: a mob the bot cannot see uses no slot", async () => {
  const { one, swung } = fighter({ types: [mob("enderman", 101, 69, -50),
    mob("zombie", 102, 69, -50)], live: [mob("zombie", 102, 69, -50)] });
  assert.equal(await one.fightNear(bed, { max: 1 }), 1);
  assert.deepEqual(swung.map((entity) => entity.name), ["zombie"]);
});

// Two zombies, no kills: the second pass fights the other zombie.
test("fightNear never fights the same mob twice", async () => {
  const { one, swung } = fighter({
    types: [mob("zombie", 101, 69, -50), mob("zombie", 103, 69, -50)],
    dies: () => false });
  assert.equal(await one.fightNear(bed), 0);
  assert.equal(swung.length, 2);
  assert.notEqual(swung[0], swung[1]);
});

// At most `max` mobs are fought; the loop stops at once when cancelled,
// and a cancelled NPC never queries RCON; without a bot, nothing is fought.
test("fightNear stops at max, on cancel and without a bot", async () => {
  const zombie = (i) => mob("zombie", 101 + i, 69, -50);
  const eight = Array.from({ length: 8 }, (_, i) => zombie(i));
  const many = fighter({ types: eight });
  assert.equal(await many.one.fightNear(bed), 3);
  const stopped = fighter({ types: eight, cancel: true });
  stopped.one.hostilesInTown = async () => { throw new Error("queried"); };
  assert.equal(await stopped.one.fightNear(bed), 0);
  const midway = fighter({ types: eight.slice(0, 2) });
  midway.one.swordUntilDead = async (entity) =>
    (midway.swung.push(entity), midway.one.cancel = true, { killed: true });
  assert.equal(await midway.one.fightNear(bed), 1);
  assert.equal(midway.swung.length, 1);
  const noBot = fighter({ types: [mob("zombie", 101, 69, -50)], bot: false });
  assert.equal(await noBot.one.fightNear(bed), 0);
});

test("fightNear fights exactly the bed box, boundary in and out",
  async () => {
    const cases = [[92, 69, -50, 1], [107, 69, -50, 1], [100, 69, -58, 1],
      [100, 69, -43, 1], [100, 63, -50, 1], [100, 73, -50, 1],
      [91, 69, -50, 0], [108, 69, -50, 0], [100, 69, -59, 0],
      [100, 69, -42, 0], [100, 62, -50, 0], [100, 74, -50, 0]];
    for (const [x, y, z, killed] of cases) {
      const { one, swung } = fighter({ types: [mob("zombie", x, y, z)] });
      assert.equal(await one.fightNear(bed), killed, `${x},${y},${z}`);
      assert.equal(swung.length, killed);
    }
  });

// A fight that throws still puts the hand back: the finally equips air.
test("fightNear equips air even when a fight throws", async () => {
  const { one, equipped } = fighter({ types: [mob("zombie", 101, 69, -50)] });
  one.swordUntilDead = async () => { throw new Error("boom"); };
  await assert.rejects(() => one.fightNear(bed), /boom/);
  assert.deepEqual(equipped, ["air"]);
});

// hostilesInTown queries one /data get per type given, no more.
test("hostilesInTown queries only the given types, default too", async () => {
  const asked = [];
  require.cache[require.resolve("../lib/core")] = { loaded: true,
    exports: { log() {}, sleep: async () => {}, rcon: async (command) => {
      asked.push(command); return ""; } } };
  require.cache[require.resolve("../lib/context")] = { loaded: true,
    exports: { getContext: () => ({ insideCity: () => true }) } };
  delete require.cache[require.resolve("../lib/npc/combat")];
  const { combatMethods: fresh } = require("../lib/npc/combat");
  const one = { ...fresh, bot: null };
  const typeOf = (command) => command.split("minecraft:")[1].split("]")[0];
  await one.hostilesInTown(["zombie"]);
  assert.deepEqual(asked.map(typeOf), ["zombie"]);
  await one.hostilesInTown(["zombie", "creeper"]);
  assert.deepEqual(asked.map(typeOf), ["zombie", "zombie", "creeper"]);
  asked.length = 0;
  await one.hostilesInTown();
  assert.deepEqual(asked.map(typeOf), [...RANGED, ...MELEE]);
});

// Wiring check, the way schedulerdeps.test.js guards bots.js source: the
// sleep code sends its monster errors to fightNear, no kill command, and
// every type the old SLEEP_BLOCKERS list deleted is one the bed fight
// queries (wither_skeleton among the old undead types stays uncovered).
const { readFileSync } = require("node:fs");
const sleepSource = readFileSync(require.resolve("../lib/npc/activities"),
  "utf8").split("async sleepAtHome()")[1]?.split("hostTick()")[0] ?? "";

test("sleepAtHome fights the bed blockers, it deletes none", () => {
  assert.match(sleepSource, /this\.fightNear\(bed\.position/, "fights them");
  assert.ok(!/kill @e/.test(sleepSource), "no kill command left");
  const blockers = ["creeper", "spider", "cave_spider", "enderman", "witch",
    "silverfish", "slime", "endermite", "pillager", "vindicator", "evoker",
    "breeze", "bogged"];
  for (const blocker of blockers) {
    assert.ok(MELEE.includes(blocker) || RANGED.includes(blocker)
      || BED_BLOCKERS.includes(blocker), blocker);
  }
});
