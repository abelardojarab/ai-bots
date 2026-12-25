// The town audit: finds the villagers and iron golems that are stuck or of
// no use, and frees them. The mayor plans it and sends the NPCs
// (lib/npc/townaudit.js). Whoever is outside the city is left alone: the
// players take villagers along to places of their own.
const { log, rcon } = require("./core");
const { posOf, uuidsOf } = require("./carts");

const MOVED = 1.5;          // blocks: who went less far has not moved
const STILL_MINUTES = 12;   // so long in one place is no rest
const LOOKS = 3;            // and seen there so often
const AT_WORK = 4;          // blocks from its workstation it works
const INDOORS = 75;         // a golem above this level is in a building
const WEAK = 70;            // health below which a golem is repaired
const MANSION = { x: -113, z: 143, radius: 65 };  // has golems of its own
const DAY = 24 * 3600000;
const flat = (one, two) => Math.hypot(one.x - two.x, one.z - two.z);
const apart = (one, two) => Math.hypot(flat(one, two), one.y - two.y);
// Returns whether a golem at a position is of no use inside a building.
const isIndoors = (at) => at.y > INDOORS
  && flat(at, MANSION) > MANSION.radius;

class TownAudit {
  // deps: state, saveState, villagers, golems, carts, insideCity
  constructor(deps, io = { rcon }) {
    this.D = deps;
    this.io = io;
  }

  // Returns where a villager or golem is, { x, y, z }, or null.
  async where(uuid) {
    return posOf(String(await this.io.rcon(`data get entity ${uuid} Pos`)));
  }

  // Returns whether a position (null: not loaded) is in the city.
  isInCity(at) {
    return Boolean(at)
      && this.D.insideCity(Math.floor(at.x), Math.floor(at.z));
  }

  // Returns whether it sits in a boat or minecart and no player is near.
  async isSeated(uuid) {
    const reply = await this.io.rcon(
      `execute as ${uuid} on vehicle if entity @s`);
    return /passed/i.test(String(reply)) && !await this.D.carts.humanNear(uuid);
  }

  // Notes where the villagers are, for findings(). To be called every few
  // minutes of the working day.
  async look(now = Date.now()) {
    const before = this.D.state.lastSeen ?? {}, seen = {};
    for (const { uuid } of this.D.villagers.list()) {
      const at = await this.where(uuid);
      if (!at) continue;
      const old = before[uuid];
      seen[uuid] = old && apart(old, at) < MOVED
        ? { ...old, looks: old.looks + 1 } : { ...at, since: now, looks: 1 };
    }
    this.D.state.lastSeen = seen;
    this.D.saveState();
  }

  // Returns why a villager needs help, or null.
  async villagerTrouble({ uuid, jobSite }, at, now) {
    if (await this.isSeated(uuid)) return "sits in a boat or minecart";
    const seen = this.D.state.lastSeen?.[uuid];
    const minutes = seen ? Math.round((now - seen.since) / 60000) : 0;
    const isStill = seen && seen.looks >= LOOKS && minutes >= STILL_MINUTES
      && apart(seen, at) < MOVED;
    return isStill && jobSite && apart(jobSite, at) > AT_WORK
      ? `has not moved for ${minutes} minutes, away from its work` : null;
  }

  // Returns why an iron golem at a position needs help, or null.
  async golemTrouble(uuid, at) {
    if (await this.isSeated(uuid)) return "sits in a boat or minecart";
    const health = Number(String(await this.io.rcon(
      `data get entity ${uuid} Health`)).match(/: ([\d.]+)f/)?.[1]);
    if (health < WEAK) return `is badly hurt (${health} of 100)`;
    return isIndoors(at) ? "stands about in a building" : null;
  }

  // Returns why one of findings() still needs help at a position, or null.
  async trouble({ uuid, kind }, at, now = Date.now()) {
    if (kind === "golem") return this.golemTrouble(uuid, at);
    const villager = this.D.villagers.list().find((one) => one.uuid === uuid);
    return villager ? this.villagerTrouble(villager, at, now) : null;
  }

  // Returns who in the city needs help: [{ uuid, kind, name, at, why,
  // times }], times: how often it was freed in the last day.
  async findings(now = Date.now()) {
    const found = [];
    const note = async (uuid, kind, name, trouble) => {
      const at = await this.where(uuid);
      if (!this.isInCity(at)) return;
      const why = await trouble(at);
      if (why) {
        found.push({ uuid, kind, name, at, why, times: this.times(uuid, now) });
      }
    };
    for (const villager of this.D.villagers.list()) {
      await note(villager.uuid, "villager", villager.name,
        (at) => this.villagerTrouble(villager, at, now));
    }
    const golems = uuidsOf(await this.io.rcon("execute as "
      + "@e[type=minecraft:iron_golem] run data get entity @s UUID"));
    for (const uuid of golems) {
      await note(uuid, "golem", `iron golem ${uuid.slice(0, 4)}`,
        (at) => this.golemTrouble(uuid, at));
    }
    return found;
  }

  times(uuid, now) {
    return (this.D.state.freed ?? []).filter((one) =>
      one.uuid === uuid && now - one.at < DAY).length;
  }

  // Returns the names of who was freed least times or more in the last day.
  often(least, now = Date.now()) {
    const names = new Map((this.D.state.freed ?? [])
      .map(({ uuid, name }) => [uuid, name]));
    return [...names].filter(([uuid]) => this.times(uuid, now) >= least)
      .map(([uuid, name]) => `${name} (${this.times(uuid, now)} times today)`);
  }

  // Repairs a golem, and sends one that isLost to a guard post. Returns
  // what was done, or null.
  async helpGolem(uuid, isLost) {
    const { golems } = this.D;
    const repaired = await golems.heal(uuid) ? "repaired" : null;
    const post = isLost ? await golems.recruit(uuid) : null;
    return [repaired, post].filter(Boolean).join(", ") || null;
  }

  // Takes one of findings() out of its trouble: a villager goes to its
  // workstation, or its bed without one, a golem to a guard post or it is
  // repaired. Nobody is taken away from a player or from outside the city.
  // Returns what was done, or null when it could not be helped.
  async free({ uuid, kind, name, why }, now = Date.now()) {
    const at = await this.where(uuid);
    if (!this.isInCity(at) || await this.D.carts.humanNear(uuid)) return null;
    const isSeated = await this.isSeated(uuid);
    if (isSeated) await this.io.rcon(`ride ${uuid} dismount`);
    const moved = kind === "golem"
      ? await this.helpGolem(uuid, isSeated || isIndoors(at))
      : await this.D.villagers.takeBack(uuid);
    const done = moved ?? (isSeated ? "out of the boat or minecart" : null);
    if (!done) return null;
    if (this.D.state.lastSeen) delete this.D.state.lastSeen[uuid];
    this.D.state.freed = [...(this.D.state.freed ?? []), { uuid, name,
      at: now }]
      .filter(({ at }) => now - at < DAY);
    this.D.saveState();
    log("audit", `${name} ${why}: ${done}`);
    return done;
  }
}

module.exports = { TownAudit };
