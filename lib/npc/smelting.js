// Smelting: the mine's raw iron and copper become ingots. The town guard's
// golems and most tools are made of iron.
const { getContext } = require("../context");

const PER_COAL = 8;     // items one piece of coal smelts
const MOST = 128;       // raw metal smelted in one go

const smeltingMethods = {
  smeltIron() {
    return this.smeltOre("iron");
  },

  // Smelts up to MOST of a raw metal, "iron" or "copper", from the
  // storehouse at its oven, with coal from there. What is not smelted, or
  // finds no room as ingots, goes back.
  // Returns what it did.
  async smeltOre(metal) {
    const raw = `raw_${metal}`, ingot = `${metal}_ingot`;
    const { inventory, team, behaviors } = getContext(this);
    await inventory.refresh();
    const coal = Math.min(inventory.count("coal"),
      Math.floor(Math.min(MOST, inventory.count(raw)) / PER_COAL));
    const none = `needs ${PER_COAL} raw ${metal} and a piece of coal`;
    if (!coal) return none;
    const fuel = (await inventory.withdraw("coal", coal)).taken;
    if (!fuel) return none;
    let taken = 0, made = 0;
    try {
      ({ taken } = await inventory.withdraw(raw, fuel * PER_COAL));
      if (!taken) return none;
      await this.workAt({ pos: behaviors.workshop.furnace,
        sound: "minecraft:block.furnace.fire_crackle" }, 8);
      if (!this.cancel) made = await inventory.deposit(ingot, taken);
    } finally {
      const unburnt = fuel - Math.ceil(made / PER_COAL);
      if (taken > made) await inventory.deposit(raw, taken - made);
      if (unburnt > 0) await inventory.deposit("coal", unburnt);
      await inventory.refresh();
    }
    if (!made) return "smelted nothing";
    const label = `smelted ${made} ${metal} ingots`;
    team.addWork({ by: this.name, type: "smelt", label, status: "done" });
    return label;
  },
};

module.exports = { smeltingMethods };
