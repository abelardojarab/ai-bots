// Furniture: every NPC keeps its own house furnished, with what it needs to
// craft, cook and store things, and works there when it can.
const { getContext } = require("../context");
const { bedSpot } = require("../floorplan");
const { rcon } = require("../core");

// what each piece is for, in the order a house gets them
const FURNITURE = {
  crafting_table: "crafting", furnace: "cooking and baking",
  chest: "keeping things", smoker: "cooking faster",
  barrel: "keeping food", bookshelf: "reading",
  stonecutter: "cutting stone for building", loom: "weaving banners",
  cartography_table: "drawing maps", smithing_table: "better tools",
};
const DAY = 24 * 3600000;
const INTERRUPTED = "interrupted while furnishing my house";
const pretty = (id) => id.replace(/_/g, " ");

const furnitureMethods = {
  // Returns the pieces in this NPC's house that still stand there:
  // { id: [x, y, z] }. One whose chunk is not loaded counts as standing.
  ownFurniture() {
    const home = getContext(this).state.houses[this.name];
    const { table, furnace, chest } = home?.workshop ?? {};
    const all = { crafting_table: table, furnace, chest, ...home?.furniture };
    return Object.fromEntries(Object.entries(all).filter(([id, pos]) => {
      const block = pos && this.blockName(...pos);
      return pos && (!block || block.replace(/\[.*/, "") === id);
    }));
  },

  // Puts a piece of furniture into this NPC's own house: one from the
  // storehouse, or else one crafted from its materials. Returns what it did.
  async furnish(id) {
    const { state, inventory, team, saveState } = getContext(this);
    const home = state.houses[this.name];
    const plot = home?.inside && state.claims.find(({ site }) =>
      site && site.x === home.x && site.z === home.z);
    if (!plot) return "no house of my own to furnish";
    if (!FURNITURE[id]) {
      return `furniture is one of: ${Object.keys(FURNITURE).map(pretty)
        .join(", ")}`;
    }
    if (this.ownFurniture()[id]) return `my house has a ${pretty(id)}`;
    await inventory.refresh();
    if (!inventory.count(id)) {
      const problem = await this.makeStation(id);
      if (problem) return `no ${pretty(id)}: ${problem}`;
    }
    if (!(await inventory.withdraw(id, 1)).taken) return "someone took it";
    const { x, y, z } = home.inside;
    await this.walkRoute({ x: x + 0.5, y, z: z + 0.5 }, { noPaths: true });
    if (this.cancel) {
      await inventory.deposit(id, 1);
      return INTERRUPTED;
    }
    // where a bed's head could go: at a wall, with room to walk around;
    // the world ends at the edge of the plot
    const block = (blockX, blockY, blockZ) => (
      blockX < plot.x1 || blockX > plot.x2
      || blockZ < plot.z1 || blockZ > plot.z2
        ? "stone" : this.blockName(blockX, blockY, blockZ));
    const spot = bedSpot(block, home.inside)?.head;
    const at = spot && [spot.x, spot.y, spot.z];
    const placed = spot && await rcon(
      `setblock ${at.join(" ")} minecraft:${id} keep`);
    if (!/Changed/.test(String(placed))) {
      await inventory.deposit(id, 1);
      return `no room for a ${pretty(id)} in my house`;
    }
    home.furniture = { ...home.furniture, [id]: at };
    saveState();
    const label = `put a ${pretty(id)} in my house, for ${FURNITURE[id]}`;
    team.addWork({ by: this.name, type: "furnish", label, status: "done" });
    return label;
  },

  // Adds the first piece this NPC's house lacks, at most one a day; an
  // interrupted try does not count. Returns what it did, or null when there
  // was nothing to do.
  async furnishHome(now = Date.now()) {
    const { state, saveState } = getContext(this);
    const home = state.houses[this.name];
    if (!home?.inside || now - (home.furnishedAt ?? 0) < DAY) return null;
    const own = this.ownFurniture();
    const lacking = Object.keys(FURNITURE).find((id) => !own[id]);
    if (!lacking) return null;
    const done = await this.furnish(lacking);
    if (done !== INTERRUPTED) {
      home.furnishedAt = now;
      saveState();
    }
    return done;
  },

  // Returns this NPC's furniture and its uses in words, "" without any.
  furnitureText() {
    const own = Object.entries(this.ownFurniture());
    if (!own.length) return "";
    return `The furniture in your house: ${own.map(([id, pos]) =>
      `${pretty(id)} at ${pos.join(" ")} (${FURNITURE[id]})`).join(", ")}. `
      + "You work there, and can add more with \"furnish\".";
  },
};

module.exports = { furnitureMethods, FURNITURE };
