// Upkeep of what is out of place in town: the animal pens.
const { log, rcon } = require("../core");
const { getContext } = require("../context");
const pens = require("../pens");

const townGuardMethods = {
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
      (uuid) => context.carts.humanNear(uuid));
    if (todo.length || shut || moved) {
      log(this.name, `pens: ${todo.length} blocks set right, ${shut} gates `
        + `shut, ${moved} animals brought to their pen`);
    }
    return { repaired: todo.length, moved };
  },
};

module.exports = { townGuardMethods };
