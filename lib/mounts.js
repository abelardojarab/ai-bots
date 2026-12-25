// The town's boats and its riding horse (behaviors.mounts.places). Each has
// a place of its own: a berth on the water, or a fence where the horse is
// tied. One that is lost is replaced there, and one left elsewhere brought
// back. drive() steers what an NPC sits on.
const { Vec3 } = require("vec3");
const { log, rcon, sleep } = require("./core");
const { uuidsOf, posOf } = require("./carts");

const STEP_MS = 50;
const AWAY = 1.5;       // blocks from its place that count as away
const LEAD = 7;         // blocks that a tied horse may stray
const MOST_FIXES = 20;  // the server puts it back this often: give up
const PLANKS = 5;       // for a boat

const PASSABLE = new RegExp("^(air|cave_air|light|short_grass|tall_grass"
  + "|fern|snow|.*_carpet|(wall_)?torch|dandelion|poppy|.*_tulip"
  + "|cornflower|azure_bluet|oxeye_daisy|allium|lily_of_the_valley)$");
const UNFIT = /fence|wall|farmland|lava|water|leaves|_bed$|rail$|cactus/;

// Returns a position for a command. Without the ".0" the server would take
// the middle of the block for a whole number.
const spot = (position) => position.map((value) => value.toFixed(1)).join(" ");

// Returns the blocks under a mount at x, z: it is 1.4 blocks wide.
function under(x, z) {
  const near = (value) => new Set([value - 0.68, value, value + 0.68]
    .map(Math.floor));
  return [...near(x)].flatMap((bx) => [...near(z)].map((bz) => [bx, bz]));
}

// Returns the height of a boat at x, z, or null when it does not fit
// there. at(x, y, z) returns a block's name, or undefined.
function afloat(at, x, y, z) {
  const level = Math.floor(y);
  const open = under(x, z).every(([bx, bz]) =>
    /^(water|kelp|seagrass)/.test(at(bx, level, bz))
    && [1, 2].every((up) => at(bx, level + up, bz) === "air"));
  return open ? y : null;
}

// Returns the height of a horse at x, z that comes from height y, or null
// when it cannot go there: it steps up and down one block at most.
function onGround(at, x, y, z) {
  let highest = -Infinity;
  for (const [bx, bz] of under(x, z)) {
    const level = [1, 0, -1].map((step) => Math.round(y) + step)
      .find((feet) => !PASSABLE.test(at(bx, feet - 1, bz)));
    if (level === undefined || UNFIT.test(at(bx, level - 1, bz))
      || [0, 1, 2].some((up) =>
        !PASSABLE.test(at(bx, level + up, bz)))) return null;
    highest = Math.max(highest, level);
  }
  return highest;
}

class Mounts {
  // deps: behaviors.mounts, carts.humanNear() and the inventory
  constructor(deps) {
    this.D = deps;
    this.riders = new Map();   // place's name -> NPC's name
  }

  places() { return this.D.behaviors.mounts.places; }

  // Returns the rides as rest spots (lib/npc/wayfinding.js), taken when an
  // NPC has it.
  spots() {
    return this.places().map((place) => {
      const [x, y, z] = place.from;
      return { x, y, z, name: place.name, aliases: place.aliases,
        mount: place, taken: this.riders.has(place.name) };
    });
  }

  // Returns the selector of a place's boat or horse.
  selector({ type, tag }, more = "") {
    return `@e[type=minecraft:${type},tag=${tag}${more}]`;
  }

  // Looks after every place that nobody rides from.
  async tendAll() {
    for (const place of this.places()) {
      if (this.riders.has(place.name)) continue;
      await this.tend(place, place.post ? LEAD : AWAY);
    }
  }

  // Returns whether an animal is the town's riding horse.
  async isRidingHorse(uuid) {
    for (const { post, tag } of this.places()) {
      if (post && /passed/i.test(String(await rcon(
        `execute as ${uuid} if entity @s[tag=${tag}]`)))) return true;
    }
    return false;
  }

  // Sees to it that a place has its boat or horse, at most away blocks
  // off. Returns its UUID, or null when there is none, or the place is out
  // of sight.
  async tend(place, away = AWAY) {
    const at = spot(place.at);
    const loaded = await rcon("execute if loaded "
      + place.at.map(Math.floor).join(" "));
    if (!/passed/i.test(String(loaded))) return null;
    const found = uuidsOf(await rcon(`execute positioned ${at} as `
      + `${this.selector(place, ",sort=nearest")} run data get entity `
      + "@s UUID"));
    // one that was out of sight when it was replaced
    for (const spare of found.slice(1)) {
      if (await this.D.carts.humanNear(spare)) continue;
      await rcon(place.post ? `tag ${spare} remove ${place.tag}`
        : `kill ${spare}`);
    }
    const uuid = found[0] ?? await this.replace(place);
    if (uuid) await this.putBack(place, uuid, away);
    return uuid;
  }

  // Finds a new boat or horse for a place: a boat from the storehouse, or
  // from its planks, and the nearest tame horse. Returns its UUID or null.
  async replace(place) {
    const at = spot(place.at);
    if (place.post) {
      await rcon(`execute positioned ${at} run tag @e[`
        + `type=minecraft:${place.type},nbt={Tame:1b},distance=..150,`
        + `sort=nearest,limit=1] add ${place.tag}`);
      await rcon(`item replace entity ${this.selector(place)} `
        + "saddle with minecraft:saddle");
    } else {
      const { inventory } = this.D;
      const [boat, planks] = [place.type, place.type.replace("boat",
        "planks")];
      if (!(await inventory.withdraw(boat, 1)).taken) {
        const { taken } = await inventory.withdraw(planks, PLANKS);
        if (taken < PLANKS) {
          await inventory.deposit(`minecraft:${planks}`, taken);
          log("mounts", `no ${boat} and no ${planks} for ${place.name}`);
          return null;
        }
      }
      await rcon(`summon minecraft:${boat} ${at} `
        + `{Tags:["${place.tag}"],Rotation:[${place.yaw}f,0f]}`);
    }
    const [uuid] = uuidsOf(await rcon("execute as "
      + `${this.selector(place)} run data get entity @s UUID`));
    if (uuid) log("mounts", `a new ${place.type} for ${place.name}`);
    return uuid ?? null;
  }

  // Brings a boat or horse that is more than away blocks off back to its
  // place, unless a player is with it, and ties a horse to its fence.
  async putBack(place, uuid, away) {
    if (await this.D.carts.humanNear(uuid)) return;
    const pos = posOf(await rcon(`data get entity ${uuid} Pos`));
    const [x, y, z] = place.at;
    if (!pos || Math.hypot(pos.x - x, pos.z - z) > away
      || Math.abs(pos.y - y) > away) {
      await rcon(`tp ${uuid} ${spot(place.at)} ${place.yaw} 0`);
      log("mounts", `brought the ${place.type} back: ${place.name}`);
    }
    if (!place.post) return;
    const leash = await rcon(`data get entity ${uuid} leash`);
    if (String(leash).includes(`[I; ${place.post.join(", ")}]`)) return;
    await rcon(`data merge entity ${uuid} `
      + `{leash:[I;${place.post.join(",")}]}`);
  }

  // Unties a horse.
  async untie(place, uuid) {
    await rcon(`data remove entity ${uuid} leash`);
    await rcon(`execute positioned ${place.post.join(" ")} run `
      + "kill @e[type=minecraft:leash_knot,distance=..1.5]");
  }

  // Steers what bot sits on from start ({ x, y, z }) through points
  // ([x, z]), speed blocks a second. Where the way is blocked it turns
  // back. Returns "there", "turned back" or, when it is not back at the
  // start, "stopped". stop() is asked on the way.
  async drive(bot, start, points, { type, speed, stop }) {
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z))?.name;
    const height = /boat/.test(type) ? afloat : onGround;
    let pos = { ...start }, fixes = 0;
    const fixed = ({ x, y, z }) => { fixes++; pos = { x, y, z }; };
    const goTo = async ([x, z]) => {
      while (Math.hypot(x - pos.x, z - pos.z) > 0.01) {
        if (stop() || fixes > MOST_FIXES) return false;
        const left = Math.hypot(x - pos.x, z - pos.z);
        const part = Math.min(1, speed * STEP_MS / 1000 / left);
        const next = { x: pos.x + (x - pos.x) * part,
          z: pos.z + (z - pos.z) * part };
        const y = height(at, next.x, pos.y, next.z);
        if (y === null) return false;
        const yaw = Math.atan2(pos.x - x, z - pos.z) * 180 / Math.PI;
        pos = { ...next, y };
        bot._client.write("vehicle_move", { ...pos, yaw, pitch: 0,
          onGround: height === onGround });
        await sleep(STEP_MS);
      }
      return true;
    };
    bot._client.on("vehicle_move", fixed);
    try {
      const passed = [[start.x, start.z]];
      for (const point of points) {
        if (await goTo(point)) {
          passed.push(point);
          continue;
        }
        if (stop() || fixes > MOST_FIXES) return "stopped";
        for (const back of passed.reverse()) {
          if (!(await goTo(back))) return "stopped";
        }
        return "turned back";
      }
      return "there";
    } finally {
      bot._client.off("vehicle_move", fixed);
    }
  }
}

module.exports = { Mounts, afloat, onGround };
