// Farm chores done by hand, as a player does them: milking, shearing and
// fishing. What they give goes into the storehouse.
const { Vec3 } = require("vec3");
const { log, sleep, rcon } = require("../core");
const { getContext } = require("../context");
const { center } = require("../pens");

const REACH = 4;              // blocks to an animal behind the fence
const LURE_MS = 4000;         // for the way through the pen to the gate
const SETTLE_MS = 600;        // until the bot knows what the server did
const COWS = 3, SHEEP = 6;    // how many in one go
const LOOKS = 4;              // how often to look for one that is near
const BITE_MS = 40000;        // no fish by then: cast again
const FISHING_REST_MS = 60 * 60000;
// may be enchanted, which the storehouse would lose: not kept
const ENCHANTED = /^(enchanted_book|bow|fishing_rod)$/;

// Returns the digits of the first number in a text, the minutes it asks to
// fish for, or undefined when it has none.
const minutesIn = (text) => String(text).match(/\d+/)?.[0];
// Returns how many minutes a fishing trip takes when asked for minutes,
// clamped to 1..4 (so -Infinity gives 1 and Infinity 4), or 1 when minutes is
// missing, 0 or not a number.
const tripMinutes = (minutes) =>
  Math.max(1, Math.min(4, Number(minutes) || 1));

// Returns the block outside a pen's gate ({ x, z }).
function outside({ gate: [x, z], x1, z1, x2, z2 }) {
  if (z === z1) return { x, z: z - 1 };
  if (z === z2) return { x, z: z + 1 };
  return x === x1 ? { x: x - 1, z } : { x: x + 1, z };
}

// Returns what a bot carries: { item: count }.
function bag(bot) {
  const counts = {};
  for (const { name, count } of bot.inventory.items()) {
    counts[name] = (counts[name] ?? 0) + count;
  }
  return counts;
}

// Returns what a bot carries more than before (a bag()).
function gained(bot, before) {
  return Object.fromEntries(Object.entries(bag(bot))
    .map(([item, count]) => [item, count - (before[item] ?? 0)])
    .filter(([, more]) => more > 0));
}

const FREE_SLOTS = 9;         // in the bag for what a chore gives

const choreMethods = {
  // Holds item and does tend(animal) with the animals of a type, from
  // outside their pen over the fence, until tend returned true for
  // as many as wanted. Returns for how many it did.
  async tendByHand(type, item, wanted, tend) {
    const { animalPens } = getContext(this).behaviors, { bot } = this;
    const pen = animalPens.pens?.find(({ types }) => types.includes(type));
    if (!pen) return 0;
    const { x, z } = outside(pen);
    await this.walkRoute({ x: x + 0.5, y: animalPens.y, z: z + 0.5 },
      { noPaths: true });
    if (this.cancel) return 0;
    const seen = new Set();
    let done = 0;
    try {
      await this.hold(item);
      await sleep(400);
      const { x: middleX, z: middleZ } = center(pen);
      const middle = new Vec3(middleX, animalPens.y, middleZ);
      for (let look = 0; look < LOOKS; look++) {
        const near = Object.values(bot.entities).filter((animal) =>
          animal.name === type && !seen.has(animal.uuid)
          && animal.position.distanceTo(bot.entity.position) <= REACH);
        for (const animal of near) {
          if (this.cancel) return done;
          seen.add(animal.uuid);
          await bot.lookAt(animal.position.offset(0, 0.7, 0), true);
          if (await tend(animal)) done++;
          if (done >= wanted) return done;
        }
        if (this.cancel || look === LOOKS - 1) break;
        await bot.lookAt(middle, true);
        await this.hold("wheat");   // cows and sheep come to who holds it
        await sleep(LURE_MS);
        await this.hold(item);
        await sleep(SETTLE_MS);
      }
    } finally {
      await this.hold("air");
    }
    return done;
  },

  // Brings what the NPC carries to the storehouse when its bag is nearly
  // full, as milk or a catch would be lost. It keeps items with components
  // (names, enchantments), which the storehouse would lose, and what finds
  // no room.
  async emptyBag() {
    const { inventory } = getContext(this), { bot } = this;
    if (bot.inventory.emptySlotCount() >= FREE_SLOTS) return;
    const kept = new Set(bot.inventory.items()
      .filter(({ components }) => components?.length).map(({ name }) => name));
    for (const [item, count] of Object.entries(bag(bot))) {
      if (kept.has(item)) continue;
      const stored = await inventory.deposit(`minecraft:${item}`, count);
      if (stored) await rcon(`clear ${this.name} minecraft:${item} ${stored}`);
    }
    await sleep(SETTLE_MS);
  },

  // Milks some cows, a storehouse bucket each. Returns how many buckets of
  // milk are in the storehouse now.
  async milkCows() {
    const { inventory } = getContext(this);
    await this.emptyBag();
    const { taken } = await inventory.withdraw("bucket", COWS);
    if (!taken) return 0;
    let milked = 0, stored = 0;
    try {
      await this.tendByHand("cow", "bucket", taken, async (cow) => {
        this.bot.useOn(cow);
        await sleep(SETTLE_MS);
        // a calf gives none
        const gave = /^Removed/.test(String(await rcon(
          `clear ${this.name} minecraft:milk_bucket`)));
        if (gave) milked++;
        return gave;
      });
    } finally {
      if (milked) {
        stored = await inventory.deposit("minecraft:milk_bucket", milked);
      }
      if (taken > milked) {
        await inventory.deposit("minecraft:bucket", taken - milked);
      }
    }
    return stored;
  },

  // Shears some sheep that have wool, and gathers what falls to the ground
  // or into the NPC's bag.
  // Returns how much wool it was.
  async shearSheep() {
    const { inventory, behaviors } = getContext(this);
    await this.emptyBag();
    const before = bag(this.bot);
    const shorn = await this.tendByHand("sheep", "shears", SHEEP,
      async (sheep) => {
        const has = async (shorn) => /passed/i.test(String(await rcon(
          `execute as ${sheep.uuid} if entity @s[nbt={Sheared:${shorn}b}]`)));
        if (!(await has(0))) return false;
        this.bot.useOn(sheep);
        await sleep(SETTLE_MS);
        return has(1);   // not a lamb
      });
    if (!shorn) return 0;
    const { x, y, z, radius } = behaviors.animalPens;
    const around = `execute positioned ${x} ${y} ${z} as `
      + `@e[type=minecraft:item,distance=..${radius + 6}] `;
    const items = String(await rcon(`${around}run data get entity @s Item`));
    const found = {}, picked = Object.entries(gained(this.bot, before))
      .filter(([item]) => /_wool$/.test(item));
    for (const [item, count] of picked) {
      found[`minecraft:${item}`] = count;
      await rcon(`clear ${this.name} minecraft:${item} ${count}`);
    }
    const dropped = new Set();
    for (const drop of items.split("entity data:")) {
      const id = drop.match(/minecraft:\w+_wool/)?.[0];
      const count = Number(drop.match(/count: (\d+)/)?.[1] ?? 0);
      if (!id || !count) continue;
      found[id] = (found[id] ?? 0) + count;
      dropped.add(id);
    }
    for (const id of dropped) {
      await rcon(`${around}if items entity @s contents ${id} run kill @s`);
    }
    let wool = 0;
    for (const [id, count] of Object.entries(found)) {
      wool += await inventory.deposit(id, count);
    }
    return wool;
  },

  // Fishes at the town's fishing place for some minutes and brings the
  // catch to the storehouse. Returns { item: count }.
  async fishByHand(minutes) {
    const { behaviors, inventory } = getContext(this), { bot } = this;
    const { at: [x, y, z], cast } = behaviors.fishing;
    await this.emptyBag();
    const target = { x: x + 0.5, y, z: z + 0.5 };
    await this.walkRoute(target, { noPaths: true });
    if (this.cancel) return {};
    const { position } = bot.entity;
    if (Math.hypot(position.x - target.x, position.z - target.z) > 1.5
      && !(await this.reachSmart(target, { name: "the jetty" }))) return {};
    const before = bag(bot), until = Date.now() + minutes * 60000;
    const water = new Vec3(...cast);
    try {
      await this.hold("fishing_rod[enchantments={lure:3}]");
      await sleep(SETTLE_MS);
      while (Date.now() < until && !this.cancel) {
        await bot.lookAt(water, true);
        await this.cast();
        await sleep(1200);   // the catch flies over
      }
    } finally {
      await this.hold("air");
    }
    await sleep(SETTLE_MS);   // until the bot knows that the rod is gone
    const caught = {};
    for (const [item, count] of Object.entries(gained(bot, before))) {
      await rcon(`clear ${this.name} minecraft:${item} ${count}`);
      if (ENCHANTED.test(item)) continue;
      const stored = await inventory.deposit(`minecraft:${item}`, count);
      if (stored) caught[item] = stored;
    }
    return caught;
  },

  // Goes fishing for a player or for the storehouse, and notes when, for
  // fishedLately(). Returns its report.
  async goFishing(minutes) {
    getContext(this).state.fishedAt = Date.now();
    await this.say("Grabbing my rod and heading down to the jetty to fish...");
    const caught =
      Object.entries(await this.fishByHand(tripMinutes(minutes)));
    const text = caught.length ? `Caught ${caught.map(([item, count]) =>
      `${count} ${item.replace(/_/g, " ")}`).join(", ")}. It's all in the `
      + "storehouse." : "Nothing was biting today.";
    await this.say(text);
    const { team, behaviors: { fishing } } = getContext(this);
    const [x, , z] = fishing.at;
    // runTask() logs a fish task itself: one entry for each trip
    if (this.current?.type !== "fish") {
      team.addWork({ by: this.name, type: "fish", label: text,
        status: "done", x, z });
    }
    return text;
  },

  // Casts the rod in the NPC's hand and reels in on a bite. Returns
  // whether something bit in time.
  async cast() {
    const { bot } = this;
    let timer, late = false;
    const slow = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        late = true;
        reject(new Error("no bite"));
      }, BITE_MS);
    });
    try {
      await Promise.race([bot.fish(), slow]);
      return true;
    } catch (error) {
      log(this.name, "fishing:", error.message);
      if (late) bot.activateItem();   // reels in; else no line is out
      return false;
    } finally {
      clearTimeout(timer);
    }
  },
};

// Returns whether somebody fished in the last hour: then nobody is sent
// again. A player's request and the agenda do not ask this.
const fishedLately = ({ fishedAt = 0 }) =>
  Date.now() - fishedAt < FISHING_REST_MS;

module.exports = { choreMethods, fishedLately, minutesIn, tripMinutes };
