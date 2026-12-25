// Rides: a round trip in one of the town's boats or on its horse
// (lib/mounts.js). The NPC climbs on and gets off like a player, puts the
// boat back at its berth and ties the horse to its fence.
const { Vec3 } = require("vec3");
const { log, sleep, rcon } = require("../core");
const { posOf } = require("../carts");
const { getContext } = require("../context");

const FENCE_BLOCKS = 6;   // how far a fence to tie an animal to may be
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// Returns the ride or the visit to a cat that a chat message (lower case)
// asks for, as the text of ACTION: relax, or null.
function outingAsked(message) {
  if (/\b(befriend|make friends|visit)\b.*\b(cats?|kitt(y|ies|ens?))\b/
    .test(message)) return "cats";
  return /\b(go|take|ride|riding|use|row|sail(ing)?)\b/.test(message)
    && /\b(boats?|sail(ing)?|horses?|pony|horseback)\b/.test(message)
    && !/\b(build|make|feed|tame|catch|leash|tie|hitch)\b/.test(message)
    ? message : null;
}

// Returns whether a chat message (lower case) wants something done with an
// animal, if it also names one.
const animalAsked = (message) =>
  /\b(catch|tame|pet|lasso|leash|cuddle|tie|hitch)\b/.test(message);

const outingMethods = {
  // Goes on a round trip with a boat or horse, spot being one of
  // Mounts.spots(). Returns how it went.
  async rideOut({ name, mount: place }) {
    const context = getContext(this), { mounts } = context;
    const rider = mounts.riders.get(place.name);
    if (rider) return this.say(`${rider} has ${name} now.`);
    mounts.riders.set(place.name, this.name);
    this.busy = { label: `riding: ${name}` };
    let result = "could not reach";
    try {
      await this.say(`I'm off for a ride with ${name}!`);
      const uuid = await this.walkToMount(place);
      if (this.cancel) {
        result = "cancelled";
        return result;
      }
      if (!uuid) {
        await this.say(`I couldn't get to ${name} this time.`);
        return "ride failed";
      }
      result = await this.tour(place, uuid);
      await this.say(result === "there" ? `That was a lovely ride with ${name}!`
        : "I couldn't get all the way round, but it was fun.");
      return `rode ${name}: ${result}`;
    } finally {
      mounts.riders.delete(place.name);
      this.busy = null;
      const [x, , z] = place.at;
      context.team.addWork({ by: this.name, type: "leisure",
        label: `ride with ${name}: ${result}`, x, z, status: this.cancel
          ? "stopped" : result === "there" ? "done" : "blocked" });
    }
  },

  // Walks to where a boat or horse is boarded. Returns its UUID, or null
  // when the NPC does not get there, or it is gone or taken.
  async walkToMount(place) {
    const [x, y, z] = place.from;
    const target = { x: x + 0.5, y, z: z + 0.5 };
    await this.walkRoute(target, { label: place.name, noPaths: true });
    if (this.cancel) return null;
    const here = this.bot.entity.position;
    const there = (flat(here, target) <= 1.5 && Math.abs(here.y - y) <= 1)
      || await this.reachSmart(target, { name: place.name });
    if (!there) return null;
    const uuid = await getContext(this).mounts.tend(place);
    const taken = uuid && await rcon(`execute as ${uuid} on passengers `
      + "if entity @s");
    return /passed/i.test(String(taken)) ? null : uuid;
  },

  // Climbs onto the boat or horse uuid, rides its round trip and leaves it
  // as it was. Returns what Mounts.drive() returned, or "stopped".
  async tour(place, uuid) {
    const { bot } = this, { mounts } = getContext(this);
    const [x, y, z] = place.from;
    this.playing = true;
    try {
      bot.pathfinder?.setGoal(null);
      if (place.post) await mounts.untie(place, uuid);
      const mount = Object.values(bot.entities)
        .find((entity) => entity.uuid === uuid);
      if (mount) bot.mount(mount);
      await sleep(600);
      if (!(await this.isOn(uuid))) {
        log(this.name, `could not climb onto ${place.name}`);
        await rcon(`ride ${this.name} mount ${uuid}`);
      }
      await sleep(2500);   // a player may hop into the boat too
      const start = posOf(await rcon(`data get entity ${uuid} Pos`));
      if (!start || !(await this.isOn(uuid))) return "stopped";
      return await mounts.drive(bot, start,
        [...place.tour, [start.x, start.z]],
        { type: place.type, speed: place.speed, stop: () => this.cancel });
    } finally {
      try {
        for (const shift of [true, false]) {
          bot._client.write("player_input", { inputs: { shift } });
          await sleep(300);
        }
        await rcon(`ride ${this.name} dismount`);
        await rcon(`tp ${this.name} ${x + 0.5} ${y} ${z + 0.5}`);
        await sleep(600);
        if (place.post) await this.tie(place, uuid);
        await mounts.tend(place);
      } finally {
        this.playing = false;
      }
    }
  },

  // Returns whether the NPC sits on the entity uuid.
  async isOn(uuid) {
    return /passed/i.test(String(await rcon(`execute as ${uuid} on `
      + `passengers if entity @s[name=${this.name}]`)));
  },

  // Ties a horse beside the NPC to its fence with a lead.
  async tie({ post }, uuid) {
    const { bot } = this;
    const horse = Object.values(bot.entities)
      .find((entity) => entity.uuid === uuid);
    const fence = bot.blockAt(new Vec3(...post));
    if (!horse || !fence) return;
    await this.hold("lead");
    await sleep(400);
    bot.useOn(horse);
    await sleep(400);
    await bot.activateBlock(fence).catch((error) =>
      log(this.name, "tying the horse failed:", error.message));
    await sleep(400);
    await this.hold("air");
  },

  // Ties the animal uuid beside the NPC to the nearest fence within
  // FENCE_BLOCKS. Returns whether there is one.
  async tieToFence(uuid) {
    const { bot } = this;
    bot.fenceIds ??= Object.values(bot.registry.blocksByName)
      .filter(({ name }) => /_fence$/.test(name)).map(({ id }) => id);
    const fence = bot.findBlock({ matching: bot.fenceIds,
      maxDistance: FENCE_BLOCKS });
    if (!fence) return false;
    const { x, y, z } = fence.position;
    await rcon(`data merge entity ${uuid} {leash:[I;${x},${y},${z}]}`);
    log(this.name, `tied an animal to the fence at ${x} ${y} ${z}`);
    return true;
  },
};

module.exports = { outingMethods, outingAsked, animalAsked };
