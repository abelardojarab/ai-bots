// Night patrol: hostile mobs inside the town are hunted down by an NPC with a real weapon, not removed by a command.
// - melee mobs (zombies, spiders, skeletons...) get a sword, fought with mineflayer-pvp;
// - creepers get the bow from a distance, so they never blow a hole in a house or a street;
// - each mob found by the server (positions over RCON) is walked to, then fought while it is in sight.
const { log, sleep, withTimeout, rcon } = require("../core");
const { getContext } = require("../context");

const D = new Proxy({}, { get: (_, p) => getContext()?.[p] });

const MELEE = ["zombie", "husk", "drowned", "zombie_villager", "skeleton", "stray", "bogged", "spider", "cave_spider", "witch",
  "pillager", "vindicator", "slime", "silverfish"];
const RANGED = ["creeper"];   // never in sword reach: its explosion breaks blocks

// "Zombie has the following entity data: [1.5d, 69.0d, -3.2d]" -> {x, y, z}
function parsePositions(text) {
  return [...String(text ?? "").matchAll(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) }));
}

const combatMethods = {
  // Where the hostile mobs inside the town are, nearest to this NPC first.
  async hostilesInTown() {
    const me = this.bot?.entity?.position;
    const found = [];
    for (const type of [...RANGED, ...MELEE]) {
      const r = await rcon(`execute as @e[type=minecraft:${type}] run data get entity @s Pos`);
      for (const p of parsePositions(r)) if (D.insideCity?.(p.x, p.z)) found.push({ type, ...p });
    }
    if (me) found.sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z));
    return found;
  },

  async equip(item) {
    await rcon(`item replace entity ${this.name} weapon.mainhand with minecraft:${item}`);
    await sleep(300);
  },

  // Bow: face the mob, draw for a second (full power), let go; again until it is gone or the time is up.
  async shootUntilDead(entity, ms = 15000) {
    const bot = this.bot;
    await this.equip("bow");
    await rcon(`item replace entity ${this.name} weapon.offhand with minecraft:arrow 64`);
    const until = Date.now() + ms;
    let shots = 0;
    while (entity.isValid && Date.now() < until && !this.cancel) {
      const d = bot.entity.position.distanceTo(entity.position);
      if (d < 6) {   // too close for a creeper: back off first
        const away = bot.entity.position.minus(entity.position).normalize().scaled(4).plus(bot.entity.position);
        await withTimeout(this.goTo(away.x, bot.entity.position.y, away.z, 1, 4000), 5000).catch(() => {});
        continue;
      }
      await bot.lookAt(entity.position.offset(0, entity.height * 0.6 + d * 0.02, 0), true);
      bot.activateItem();
      await sleep(1100);
      bot.deactivateItem();
      shots++;
      await sleep(400);
    }
    await rcon(`item replace entity ${this.name} weapon.offhand with minecraft:air`);
    return { killed: !entity.isValid, shots };
  },

  async swordUntilDead(entity, ms = 15000) {
    const bot = this.bot;
    if (!bot.pvp) return { killed: false };
    await this.equip("iron_sword");
    bot.pvp.attack(entity);
    const until = Date.now() + ms;
    while (entity.isValid && Date.now() < until && !this.cancel) await sleep(250);
    try { bot.pvp.stop(); } catch {}
    return { killed: !entity.isValid };
  },

  async nightPatrol({ max = 8 } = {}) {
    const bot = this.bot;
    if (!bot?.entity) return "not in the game";
    this.busy = { label: "on night patrol" };
    const targets = (await this.hostilesInTown()).slice(0, max);
    if (!targets.length) return "night patrol: the town is clear";
    let killed = 0, missed = 0;
    const kinds = {};
    for (const t of targets) {
      if (this.cancel) break;
      // walk over (a long way: hop closer first, the patrol is about the fight, not the walk)
      const far = Math.hypot(t.x - bot.entity.position.x, t.z - bot.entity.position.z);
      if (far > 60) await rcon(`tp ${this.name} ${t.x + 8} ${t.y} ${t.z + 8}`);
      await withTimeout(this.walkRoute({ x: t.x, y: t.y, z: t.z }, { noPaths: true }), 45000).catch(() => {});
      let mob = bot.nearestEntity((e) => e.name === t.type && e.position.distanceTo(bot.entity.position) < 16);
      // no walkable way there (a fenced yard, a roof): step to where the mob stood, as a player would climb over
      if (!mob) {
        await rcon(`tp ${this.name} ${t.x.toFixed(1)} ${t.y.toFixed(1)} ${t.z.toFixed(1)}`);
        await sleep(1200);
        mob = bot.nearestEntity((e) => e.name === t.type && e.position.distanceTo(bot.entity.position) < 16);
      }
      if (!mob) { missed++; continue; }
      const r = RANGED.includes(t.type) ? await this.shootUntilDead(mob) : await this.swordUntilDead(mob);
      if (r.killed) { killed++; kinds[t.type] = (kinds[t.type] ?? 0) + 1; } else missed++;
    }
    await this.equip("air");
    const what = Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(", ");
    const msg = killed ? `night patrol: fought off ${what}${missed ? ` (${missed} got away)` : ""}` : `night patrol: ${missed} mobs got away`;
    D.team?.addWork({ by: this.name, type: "patrol", label: msg, status: "done", x: Math.floor(bot.entity.position.x), z: Math.floor(bot.entity.position.z) });
    log(this.name, msg);
    return msg;
  },
};

module.exports = { combatMethods, parsePositions, MELEE, RANGED };
