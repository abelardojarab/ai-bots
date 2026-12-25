// Upkeep of what is out of place in town: dropped blocks, things before
// doors, the animal pens and the iron golems' posts.
const { log, sleep, rcon, readJSON } = require("../core");
const path = require("path");
const { getContext } = require("../context");
const strays = require("../strayblocks");
const pens = require("../pens");
const { IRON } = require("../golems");

const DOORS = path.join(__dirname, "..", "..", "doors.json");
const LOW = 64, HIGH = 95;  // the levels of the town's floors
const MOST = 60;            // soil blocks taken away in a round

const townGuardMethods = {
  // Takes away the blocks that endermen dropped in the city and what
  // stands right before or behind a door (lib/strayblocks.js), as far as
  // the online bots see. A villager's workstation is set up again at its
  // home. Returns how many.
  async strayBlocks() {
    const context = getContext(this);
    const at = (x, y, z) => context.team.blockAt(x, y, z)?.name;
    // by place: the city's boxes overlap
    const soil = new Map();
    const note = (x, y, z) => soil.set(`${x},${y},${z}`, { x, y, z });
    const { doors } = readJSON(DOORS, { doors: [] });
    const atDoors = strays.atDoors(doors, at);
    for (const { x, y, z, name } of atDoors) {
      if (strays.SOIL.test(name)) note(x, y, z);
    }
    for (const part of context.cityBoxes().flatMap(strays.chunks)) {
      if (this.cancel) return 0;
      if (at(part.x1, LOW, part.z1) === undefined) continue;
      for (let x = part.x1; x <= part.x2; x++) {
        for (let z = part.z1; z <= part.z2; z++) {
          if (!context.insideCity(x, z)) continue;
          for (let y = LOW; y <= HIGH; y++) {
            if (strays.dropped(x, y, z, at)) note(x, y, z);
          }
        }
      }
      // the other bots move on in between
      await sleep(20);
    }
    let gone = 0;
    this.beginJob("misplaced blocks", true);
    try {
      for (const { x, y, z } of [...soil.values()].slice(0, MOST)) {
        if (this.cancel) break;
        // it may have gone since
        const name = at(x, y, z) ?? "";
        if (!strays.SOIL.test(name)) continue;
        log(this.name, `${name} out of place at ${x} ${y} ${z}`);
        await this.place(x, y, z, "minecraft:air");
        context.golems.sighted({ x, z });
        gone++;
      }
    } finally {
      this.endJob();
    }
    for (const { x, y, z } of atDoors) {
      if (this.cancel) break;
      const name = at(x, y, z) ?? "";
      if (!strays.STATION.test(name)) continue;
      log(this.name, `${name} out of place at ${x} ${y} ${z}`);
      await this.clearStation(x, y, z);
      gone++;
    }
    return gone;
  },

  // Takes the workstation at x y z away: into the storehouse, or to the
  // home of the villager who works at it.
  async clearStation(x, y, z) {
    const { EXTRA } = require("./actions");
    await EXTRA.tidystations.call(this, { stations: [[x, y, z]] });
    if (!getContext(this).villagers.knownSites().has(`${x},${y},${z}`)) {
      return;
    }
    await EXTRA.drystations.call(this,
      { zones: [{ x1: x, x2: x, z1: z, z2: z }], y1: y, y2: y });
  },

  // Shuts the doors, but iron ones, that stand open with nobody within 3
  // blocks: the NPCs shut those they open, but a restart, a teleport or a
  // player leaves one open now and then. One held open by redstone stays
  // so. Returns how many.
  async shutDoors() {
    let shut = 0;
    for (const { x, y, z, lower } of readJSON(DOORS, { doors: [] }).doors) {
      if (!lower || /iron_door/.test(lower)) continue;
      const at = `${x} ${y} ${z}`;
      const door = (open) => lower.replace(/open=\w+/, `open=${open}`)
        .replace(/powered=\w+/, "powered=false");
      const reply = await rcon(`execute positioned ${x + 0.5} ${y} `
        + `${z + 0.5} unless entity @a[distance=..3] if block ${at} `
        + `${door(true)} `
        + `run setblock ${at} ${door(false)}`);
      if (/Changed/i.test(String(reply))) shut++;
    }
    if (shut) log(this.name, `shut ${shut} doors that stood open`);
    return shut;
  },

  // Repairs the pens' fences and gates, shuts the gates, and brings every
  // animal into the pen of its kind. Returns { repaired, moved }.
  async tidyPens() {
    const context = getContext(this), area = context.behaviors.animalPens;
    const at = (x, y, z) => context.team.blockAt(x, y, z)?.name;
    const todo = pens.repairs(area.pens, area.y, at);
    for (const { x, y, z, block } of todo) {
      log(this.name, `pens: ${at(x, y, z)} at ${x} ${y} ${z} becomes ${block}`);
      await rcon(`setblock ${x} ${y} ${z} ${block}`);
    }
    const shut = await pens.shutGates(area.pens, area.y);
    const moved = await pens.sort(area.pens, { ...area, radius: 40 },
      async (uuid) => await context.carts.humanNear(uuid)
        || Boolean(await context.mounts?.isRidingHorse(uuid)));
    if (todo.length || shut || moved) {
      log(this.name, `pens: ${todo.length} blocks set right, ${shut} gates `
        + `shut, ${moved} animals brought to their pen`);
    }
    return { repaired: todo.length, moved };
  },

  // The adviser directs the town guard (lib/golems.js), and smelts iron
  // first when there are not enough ingots for a golem.
  async directGuard() {
    this.busy = { label: "directing the iron golems" };
    const context = getContext(this);
    await context.inventory.refresh();
    if (context.inventory.count("iron_ingot") < IRON) {
      await this.smeltIron();
    }
    if (this.cancel) return "stopped";
    const report = await context.golems.muster();
    context.team.addWork({ by: this.name, type: "guard", label: report,
      status: "done" });
    return report;
  },
};

module.exports = { townGuardMethods };
