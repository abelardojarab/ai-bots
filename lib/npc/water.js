// How the NPCs keep out of deep water: where to meet a player who is over
// it, how to stay afloat, and the way back to the shore.
const { log, rcon } = require("../core");
const { getContext } = require("../context");

// how far beside and under a player a place to stand may be
const SHORE_BLOCKS = 16, DROP_BLOCKS = 64;
// neither to stand on nor to fall through
const HAZARD = new RegExp("^(water|lava|fire|soul_fire|bubble_column|kelp"
  + "|kelp_plant|seagrass|tall_seagrass|powder_snow|sweet_berry_bush)$");

// the columns around a position, the nearest first
const COLUMNS = [];
for (let x = -SHORE_BLOCKS; x <= SHORE_BLOCKS; x += 2) {
  for (let z = -SHORE_BLOCKS; z <= SHORE_BLOCKS; z += 2) COLUMNS.push([x, z]);
}
COLUMNS.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));

const waterMethods = {
  // Returns the nearest place to stand at or below a position, looking at
  // every other column up to SHORE_BLOCKS to each side and DROP_BLOCKS
  // down, or null when it sees none.
  groundNear({ x, y, z }) {
    const { team } = getContext(this);
    const top = Math.floor(y) + 1;
    for (const [dx, dz] of COLUMNS) {
      const columnX = Math.floor(x) + dx, columnZ = Math.floor(z) + dz;
      let level = top, below = team.blockAt(columnX, level, columnZ);
      while (level > top - DROP_BLOCKS && below?.boundingBox === "empty"
        && !HAZARD.test(below.name)) {
        below = team.blockAt(columnX, --level, columnZ);
      }
      if (top - level >= 2 && below?.boundingBox === "block") {
        return { x: columnX + 0.5, y: level + 1, z: columnZ + 0.5 };
      }
    }
    return null;
  },

  // Returns where to stand to meet a player who is at who (locate()):
  // before them, or else on the nearest ground; where they are when no
  // ground is in sight; and null when that is because of water.
  async meetingPlace(player, who) {
    const front = this.frontOf(who);
    if (front.x !== who.x || front.z !== who.z) return front;
    const ground = this.groundNear(who);
    if (ground) return ground;
    const over = await rcon(`execute at ${player} positioned over `
      + "motion_blocking if block ~ ~-1 ~ minecraft:water");
    return /passed/i.test(over ?? "") ? null : front;
  },

  // Swims up while the NPC is in water with nowhere to go: a bot that does
  // not swim sinks. A game or bed takes the key back. Runs a few times a
  // second.
  float() {
    const { bot } = this;
    if (!bot?.entity) return;
    const swim = Boolean(bot.entity.isInWater) && !this.playing
      && !this.sleepingNow && !bot.pathfinder?.isMoving?.();
    // noted on the bot: a new one after a lost connection holds no key
    if (swim === Boolean(bot.floating)) return;
    bot.floating = swim;
    bot.setControlState("jump", swim);
  },

  // Takes an NPC that cannot get out of the water to dry ground nearby.
  // Returns whether it is ashore.
  async toShore() {
    const { x, z } = this.bot.entity.position;
    const ashore = await this.hopToGround(Math.floor(x), Math.floor(z));
    if (ashore) log(this.name, "swam ashore");
    return ashore;
  },
};

module.exports = { waterMethods };
