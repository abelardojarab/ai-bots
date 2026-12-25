// The town guard: iron golems at posts (behaviors.defense.posts). They
// fight the endermen that drop dirt in town. Some more patrol: they move
// on to another post at every muster, first to where the most dropped
// blocks were found. The adviser directs them, at night the scheduler.
const { log, rcon } = require("./core");
const { uuidsOf } = require("./carts");

const GUARD = "town_guard";
const STREET_Y = 69;
const STRAY = 20;           // blocks from its post a guard is fetched from
const NEAR = 24;            // blocks from a post that belong to it
const HEALTH = 100, WEAK = 70;
const IRON = 36;            // ingots in a golem: 4 blocks
const DAY = 24 * 3600000;

// Returns the position in a server reply, or null.
function position(reply) {
  const match = String(reply ?? "")
    .match(/\[(-?[\d.E-]+)d, (-?[\d.E-]+)d, (-?[\d.E-]+)d\]/);
  return match && { x: +match[1], y: +match[2], z: +match[3] };
}
const distance = (one, two) => Math.hypot(one.x - two.x, one.z - two.z);

class Golems {
  // deps: behaviors, routes, inventory, state, saveState, cityBoxes
  constructor(deps, io = { rcon }) {
    this.D = deps;
    this.io = io;
  }

  // Notes that a dropped block was found at a position.
  sighted({ x, z }, now = Date.now()) {
    const seen = (this.D.state.endermanBlocks ??= []);
    seen.push({ x, z, at: now });
    this.D.state.endermanBlocks = seen
      .filter(({ at }) => now - at < DAY).slice(-200);
  }

  // Returns the posts with the dropped blocks of the last day near each.
  posts(now = Date.now()) {
    const seen = (this.D.state.endermanBlocks ?? [])
      .filter(({ at }) => now - at < DAY);
    return this.D.behaviors.defense.posts.map((post) => ({ ...post,
      blocks: seen.filter((spot) => distance(spot, post) <= NEAR).length }));
  }

  // Returns the post of each of count patrols: at run 0 the most troubled
  // ones, and the next ones at every run. posts must not be empty.
  patrols(posts, count, run) {
    const byTrouble = [...posts].sort((one, two) => two.blocks - one.blocks);
    return Array.from({ length: count }, (_, index) =>
      byTrouble[(run * count + index) % byTrouble.length]);
  }

  // Returns the loaded golems in town: [{ uuid, x, y, z, guard }], those
  // under the street (an iron farm) and on roofs left out; null when the
  // server did not answer.
  async golems() {
    const found = new Map();
    for (const { x1, z1, x2, z2 } of this.D.cityBoxes()) {
      const who = (tag) => `execute as @e[type=minecraft:iron_golem,${tag}`
        + `x=${x1},y=66,z=${z1},dx=${x2 - x1},dy=8,dz=${z2 - z1}] run data `
        + "get entity @s UUID";
      const all = await this.io.rcon(who(""));
      const tagged = await this.io.rcon(who(`tag=${GUARD},`));
      if (all === null || tagged === null) return null;
      const guards = new Set(uuidsOf(tagged));
      for (const uuid of uuidsOf(all)) {
        const reply = await this.io.rcon(`data get entity ${uuid} Pos`);
        if (reply === null) return null;
        const spot = position(reply);
        // without one it is gone since
        if (spot) found.set(uuid, { uuid, ...spot, guard: guards.has(uuid) });
      }
    }
    return [...found.values()];
  }

  // Returns the street cell to stand on nearest a post, or null. It has
  // room around it: a golem in a corner has its head in the wall and dies.
  ground(post) {
    const { routes } = this.D;
    const cell = routes.hasGrid()
      && routes.nearestWalkable(post.x, post.z, 12, STREET_Y, true);
    return cell ? { x: cell.x + 0.5, z: cell.z + 0.5,
      y: routes.grid.y[routes.idx(cell.x, cell.z)] } : null;
  }

  // Puts a guard at every post and sends the patrols on. A post without
  // one gets the nearest free golem, else a new one from the storehouse's
  // iron. Heals the weak. Returns the report; without posts, or when the
  // server did not answer, it only says so and changes nothing.
  async muster(now = Date.now()) {
    const { defense } = this.D.behaviors;
    const posts = this.posts(now);
    if (!posts.length) return "no guard posts";
    const golems = await this.golems();
    if (!golems) return "the golems could not be counted";
    const run = this.D.state.guardRun ?? 0;
    this.D.state.guardRun = run + 1;
    const stations = [...posts,
      ...this.patrols(posts, defense.patrols, run)];
    const count = { moved: 0, recruited: 0, built: 0, healed: 0, missing: 0 };
    let unseen = 0;  // stations that no NPC is near enough to load
    const take = (post, guard) => {
      const near = golems.filter((golem) => golem.guard === guard)
        .sort((one, two) => distance(one, post) - distance(two, post))[0];
      if (near) golems.splice(golems.indexOf(near), 1);
      return near;
    };
    for (const post of stations) {
      const spot = this.ground(post);
      const loaded = spot && /passed/i.test(String(await this.io.rcon(
        `execute if loaded ${post.x} ${STREET_Y} ${post.z}`)));
      if (!loaded) { count.missing++; unseen++; continue; }
      const to = `${spot.x} ${spot.y} ${spot.z}`;
      let golem = take(post, true);
      if (!golem) {
        golem = take(post, false);
        if (golem) {
          await this.io.rcon(`tag ${golem.uuid} add ${GUARD}`);
          count.recruited++;
        }
      }
      if (!golem) {
        if (await this.build(to)) count.built++;
        else count.missing++;
        continue;
      }
      await this.io.rcon(`data merge entity ${golem.uuid} `
        + "{PersistenceRequired:1b}");
      if (distance(golem, post) > STRAY) {
        await this.io.rcon(`tp ${golem.uuid} ${to}`);
        count.moved++;
      }
      if (await this.heal(golem.uuid)) count.healed++;
    }
    // more guards than posts: free again. With a station out of sight,
    // one left over may belong there
    const extra = unseen ? [] : golems.filter((golem) => golem.guard);
    for (const { uuid } of extra) {
      await this.io.rcon(`tag ${uuid} remove ${GUARD}`);
    }
    this.D.saveState();
    this.report = `town guard: ${stations.length - count.missing} of `
      + `${stations.length} iron golems on duty (${count.moved} sent to `
      + `their post, ${count.recruited} recruited, ${count.built} built, `
      + `${count.healed} repaired)`;
    const [worst] = [...posts].sort((one, two) => two.blocks - one.blocks);
    if (worst.blocks) {
      this.report += `; endermen dropped the most blocks near ${worst.name}`;
    }
    log("guard", this.report);
    return this.report;
  }

  // Makes any golem a guard: it goes to the post with the fewest golems
  // near. Returns what was done, or null when no post is in sight.
  async recruit(uuid) {
    const golems = (await this.golems() ?? [])
      .filter((golem) => golem.uuid !== uuid);
    const near = (post) => golems.filter((golem) =>
      distance(golem, post) <= NEAR).length;
    const posts = this.posts().map((post) => ({ ...post, near: near(post) }))
      .sort((one, two) => one.near - two.near);
    for (const post of posts) {
      const spot = this.ground(post);
      if (!spot || !/passed/i.test(String(await this.io.rcon(
        `execute if loaded ${post.x} ${STREET_Y} ${post.z}`)))) continue;
      await this.io.rcon(`tag ${uuid} add ${GUARD}`);
      await this.io.rcon(`data merge entity ${uuid} {PersistenceRequired:1b}`);
      await this.io.rcon(`tp ${uuid} ${spot.x} ${spot.y} ${spot.z}`);
      return `on guard at ${post.name}`;
    }
    return null;
  }

  // Builds a guard at a position from the storehouse's iron. Returns
  // whether it could.
  async build(to) {
    const { taken } = await this.D.inventory.withdraw("iron_ingot", IRON);
    const made = taken === IRON && /Summoned/i.test(String(
      await this.io.rcon(`summon minecraft:iron_golem ${to} `
        + `{PlayerCreated:1b,PersistenceRequired:1b,Tags:["${GUARD}"]}`)));
    if (!made && taken) await this.D.inventory.deposit("iron_ingot", taken);
    return made;
  }

  // Repairs a guard with an iron ingot when it is weak. Returns whether
  // it did.
  async heal(uuid) {
    const reply = await this.io.rcon(`data get entity ${uuid} Health`);
    const health = Number(String(reply).match(/: ([\d.]+)f/)?.[1]);
    if (!(health < WEAK)) return false;
    const { taken } = await this.D.inventory.withdraw("iron_ingot", 1);
    if (!taken) return false;
    await this.io.rcon(`data merge entity ${uuid} {Health:${HEALTH}f}`);
    return true;
  }
}

module.exports = { Golems, IRON };
