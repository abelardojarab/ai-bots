// The NPCs' pets: up to five each, and never in a minecart. A cart takes up any
// animal it touches, except one of a team without collisions.
const { rcon } = require("./core");
const { uuidsOf } = require("./carts");

const TEAM = "npc_pets";
const SPARE = "npc_pet_spare";
// a pet unseen this long is lost: an unloaded area hides one that is not
const LOST_MS = 24 * 3600 * 1000;
const MAX_PETS = 5;

class Pets {
  // deps.state.pets: when each NPC's pet was last seen
  constructor(deps, io = { rcon }) {
    this.D = deps;
    this.io = io;
  }

  async makeTeam() {
    await this.io.rcon(`team add ${TEAM}`);
    await this.io.rcon(`team modify ${TEAM} collisionRule never`);
  }

  // Returns the UUIDs of name's loaded pets, the nearest to it first.
  async loaded(name, type) {
    return uuidsOf(await this.io.rcon(`execute at ${name} as @e[type=`
      + `minecraft:${type},tag=pet_${name.toLowerCase()},sort=nearest]`
      + " run data get entity @s UUID"));
  }

  // Keeps name's nearest MAX_PETS pets with it. Any other sits down at
  // home ({ x, y, z }; null: where it is), as a spare. Returns "kept",
  // "missing" (they may be in an unloaded area) or "lost" (unseen for a
  // day, or never seen: the NPC needs a new one).
  async keep(name, type, home, now = Date.now()) {
    await this.makeTeam();
    const all = await this.loaded(name, type);
    const copies = all.slice(MAX_PETS);
    const seen = (this.D.state.pets ??= {});
    if (!all.length) {
      seen[name] ??= 0;
      return now - seen[name] > LOST_MS ? "lost" : "missing";
    }
    seen[name] = now;
    for (const uuid of all) {
      await this.io.rcon(`team join ${TEAM} ${uuid}`);
      await this.io.rcon(`execute as ${uuid} on vehicle if entity `
        + `@s[type=minecraft:minecart] run ride ${uuid} dismount`);
    }
    for (const uuid of copies) {
      await this.io.rcon(`tag ${uuid} add ${SPARE}`);
      await this.io.rcon(`tag ${uuid} remove pet_${name.toLowerCase()}`);
      await this.io.rcon(`data merge entity ${uuid} {Sitting:1b}`);
      if (home) {
        await this.io.rcon(`tp ${uuid} ${home.x + 0.5} ${home.y} `
          + `${home.z + 0.5}`);
      }
    }
    return "kept";
  }
}

module.exports = { Pets, SPARE, LOST_MS, MAX_PETS };
