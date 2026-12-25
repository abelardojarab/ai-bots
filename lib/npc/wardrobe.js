// The wardrobe: an armor stand in every NPC's house for its armor and sword,
// tools in its chest, and changing between everyday clothes and armor.
const { getContext } = require("../context");
const { rcon } = require("../core");
const { parseItems, componentsToSpec } = require("../inventory");

const DAY = 24 * 3600000;
const WORN = { chestplate: "armor.chest", leggings: "armor.legs",
  boots: "armor.feet" };
const SLOTS = { ...WORN, sword: "weapon.mainhand" };
const TOOLS = ["pickaxe", "axe", "shovel", "hoe"];
const INTERRUPTED = "interrupted at my wardrobe";

const wardrobeMethods = {
  // The selector of this NPC's armor stand.
  standSelector() {
    return "@e[type=minecraft:armor_stand,limit=1,"
      + `tag=wardrobe_${this.name.toLowerCase()}]`;
  },

  // Takes one of the first of ids that the storehouse has or, unless it is
  // of iron, can make: the iron ingots are for the town guard. Returns it as
  // the item commands write it, or null.
  async fetchGear(ids) {
    const { inventory } = getContext(this);
    for (const id of ids) {
      if (this.cancel) return null;
      await inventory.refresh();
      if (!inventory.count(id)
        && (id.startsWith("iron_") || await this.makeStation(id))) continue;
      const { taken, stacks } = await inventory.withdraw(id, 1);
      if (taken) {
        return `minecraft:${id}${componentsToSpec(stacks[0].components)}`;
      }
    }
    return null;
  },

  // Puts an armor stand at a wall of the own house. Armor this NPC wears
  // stays its gear. Returns null, or why there is no stand.
  async placeStand(home) {
    const { inventory, saveState } = getContext(this);
    if (!await this.fetchGear(["armor_stand"])) {
      return this.cancel ? INTERRUPTED : "no armor stand";
    }
    await this.walkRoute({ x: home.inside.x + 0.5, y: home.inside.y,
      z: home.inside.z + 0.5 }, { noPaths: true });
    const { head, foot } = (!this.cancel && this.furnitureSpot(true)) || {};
    // it looks from the wall into the room
    const reply = head && await rcon("summon minecraft:armor_stand "
      + `${head.x + 0.5} ${head.y} ${head.z + 0.5} `
      + `{Tags:["wardrobe_${this.name.toLowerCase()}"],ShowArms:1b,`
      + `Rotation:[${Math.round(Math.atan2(head.x - foot.x, foot.z - head.z)
        * 180 / Math.PI)}f,0f]}`);
    if (!/^Summoned/.test(String(reply))) {
      await inventory.deposit("armor_stand", 1);
      return this.cancel ? INTERRUPTED : "no room for an armor stand";
    }
    const { armored = false, gear = {} } = home.wardrobe ?? {};
    home.wardrobe = { armored,
      at: [head.x, head.y, head.z],
      gear: Object.fromEntries(Object.entries(gear).filter(([name]) =>
        TOOLS.includes(name) || (armored && WORN[name]))) };
    saveState();
    return null;
  },

  // Walks to the armor stand. Returns whether it still stands there.
  async atStand(home) {
    if (!home.wardrobe) return false;
    await this.walkRoute({ x: home.inside.x + 0.5, y: home.inside.y,
      z: home.inside.z + 0.5 }, { noPaths: true });
    return /passed/.test(String(
      await rcon(`execute if entity ${this.standSelector()}`)));
  },

  // Sets up the armor stand, its armor and sword, and the tools in the chest
  // at home, as far as the storehouse allows. Returns what it added, null
  // when it added nothing, or why it could not finish.
  async wardrobe() {
    const { state, inventory, team, saveState } = getContext(this);
    const home = state.houses[this.name];
    if (!this.homePlot()) return "no house of my own for a wardrobe";
    if (!await this.atStand(home)) {
      const problem = await this.placeStand(home);
      if (problem) return problem;
    }
    if (home.wardrobe.armored
      && Object.keys(WORN).some((shape) => !home.wardrobe.gear[shape])) {
      // or a new piece on the stand would be lost at the next change
      const change = await this.outfit(false);
      if (home.wardrobe.armored) return change;
    }
    const added = [];
    const store = async (name, spec, command) => {
      if (/^Replaced/.test(await rcon(`${command} with ${spec}`))) {
        home.wardrobe.gear[name] = spec;
        saveState();
        added.push(name);
      } else await inventory.depositSpec(spec);
    };
    const { armor } = this.cfg;
    for (const [shape, slot] of Object.entries(SLOTS)) {
      if (home.wardrobe.gear[shape]) continue;
      const metal = shape === "sword" && armor === "leather" ? "stone" : armor;
      const spec = await this.fetchGear([`${metal}_${shape}`]);
      if (spec) {
        await store(shape, spec,
          `item replace entity ${this.standSelector()} ${slot}`);
      }
    }
    const at = home.workshop?.chest?.join(" ");
    for (const tool of at ? TOOLS : []) {
      if (home.wardrobe.gear[tool]) continue;
      const reply = String(await rcon(`data get block ${at} Items`));
      if (!/block data: \[/.test(reply)) break;
      const items = parseItems(reply);
      const free = [...Array(27).keys()]
        .find((slot) => !items.some((item) => item.slot === slot));
      if (free === undefined) break;
      const spec = await this.fetchGear([`iron_${tool}`, `stone_${tool}`]);
      if (spec) {
        await store(tool, spec, `item replace block ${at} container.${free}`);
      }
    }
    if (this.cancel) return INTERRUPTED;
    if (!added.length) return null;
    const label = `put my ${added.join(", ")} away at home`;
    team.addWork({ by: this.name, type: "wardrobe", label, status: "done" });
    return label;
  },

  // Changes into the armor from the stand, or back into everyday clothes: to
  // armored, or to the other outfit without it. Returns what it did.
  async outfit(armored) {
    const { state, team, saveState } = getContext(this);
    const home = state.houses[this.name];
    if (!home?.wardrobe) return "no armor stand at home yet";
    const slots = Object.keys(WORN)
      .filter((shape) => home.wardrobe.gear[shape])
      .map((shape) => WORN[shape]);
    if (!slots.length) return "no armor on my stand yet";
    const target = armored ?? !home.wardrobe.armored;
    const clothes = target ? "my armor" : "my everyday clothes";
    if (target === home.wardrobe.armored) return `I already wear ${clothes}`;
    if (!await this.atStand(home)) return "my armor stand is gone";
    if (this.cancel) return INTERRUPTED;
    const [from, to] = target ? [this.standSelector(), this.name]
      : [this.name, this.standSelector()];
    // everything is copied before the first piece is taken off: a change that
    // fails halfway loses nothing
    const undress = async (who, worn) => {
      for (const slot of worn) {
        await rcon(`item replace entity ${who} ${slot} with minecraft:air`);
      }
    };
    for (const [index, slot] of slots.entries()) {
      const reply = await rcon(
        `item replace entity ${to} ${slot} from entity ${from} ${slot}`);
      if (/^Replaced/.test(reply)) continue;
      await undress(to, slots.slice(0, index));
      return `could not change: ${reply}`;
    }
    await undress(from, slots);
    home.wardrobe.armored = target;
    saveState();
    const label = `changed into ${clothes}`;
    team.addWork({ by: this.name, type: "outfit", label, status: "done" });
    return label;
  },

  // Once a day: completes the wardrobe, or else changes the outfit. Returns
  // what it did, or null when it is not time or it has no house.
  async wardrobeHome(now = Date.now()) {
    const { state, saveState } = getContext(this);
    const home = state.houses[this.name];
    if (!home?.inside || now - (home.dressedAt ?? 0) < DAY) return null;
    const wasArmored = home.wardrobe?.armored;
    // completing the wardrobe takes the armor off, which is a change too
    const done = await this.wardrobe()
      ?? (wasArmored && !home.wardrobe.armored
        ? "changed into my everyday clothes" : await this.outfit());
    if (done !== INTERRUPTED) {
      home.dressedAt = now;
      saveState();
    }
    return done;
  },

  // Returns in words what this NPC keeps in its wardrobe, "" without one.
  wardrobeText() {
    const kept = getContext(this).state.houses[this.name]?.wardrobe;
    if (!kept) return "";
    return `Your armor stand is at ${kept.at.join(" ")} in your house. Your `
      + `gear: ${Object.values(kept.gear).map((spec) => spec
        .replace(/^minecraft:|\[.*/g, "").replace(/_/g, " ")).join(", ")}. `
      + `You wear ${kept.armored ? "your armor" : "everyday clothes"} now; `
      + "\"outfit\" changes it.";
  },
};

module.exports = { wardrobeMethods };
