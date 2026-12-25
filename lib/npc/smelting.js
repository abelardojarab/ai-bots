// Smelting: the mine's raw iron becomes the ingots that the town guard's
// golems and most tools are made of.
const { getContext } = require("../context");

const PER_COAL = 8;     // items one piece of coal smelts
const MOST = 128;       // raw iron smelted in one go

const smeltingMethods = {
  // Smelts up to MOST raw iron from the storehouse at its oven, with coal
  // from there. What is not smelted, or finds no room as ingots, goes back.
  // Returns what it did.
  async smeltIron() {
    const { inventory, team, behaviors } = getContext(this);
    await inventory.refresh();
    const coal = Math.min(inventory.count("coal"),
      Math.floor(Math.min(MOST, inventory.count("raw_iron")) / PER_COAL));
    const none = `needs ${PER_COAL} raw iron and a piece of coal`;
    if (!coal) return none;
    const fuel = (await inventory.withdraw("coal", coal)).taken;
    if (!fuel) return none;
    let taken = 0, made = 0;
    try {
      ({ taken } = await inventory.withdraw("raw_iron", fuel * PER_COAL));
      if (!taken) return none;
      await this.workAt({ pos: behaviors.workshop.furnace,
        sound: "minecraft:block.furnace.fire_crackle" }, 8);
      if (!this.cancel) made = await inventory.deposit("iron_ingot", taken);
    } finally {
      const unburnt = fuel - Math.ceil(made / PER_COAL);
      if (taken > made) await inventory.deposit("raw_iron", taken - made);
      if (unburnt > 0) await inventory.deposit("coal", unburnt);
      await inventory.refresh();
    }
    if (!made) return "smelted nothing";
    const label = `smelted ${made} iron ingots`;
    team.addWork({ by: this.name, type: "smelt", label, status: "done" });
    return label;
  },
};

module.exports = { smeltingMethods };
