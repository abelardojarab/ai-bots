// Fixtures the town keeps in shape: entrance steps, lanterns and stair railings the NPCs placed. The maintenance round
// puts back any that went missing (turned to air: broken by a creeper, a mob or by accident). A block that was
// replaced by something else is someone's change and is left alone.
const path = require("path");
const { readJSON, updateJSON } = require("./core");

const FILE = path.join(__dirname, "..", "fixtures.json");

// list: [{x, y, z, block, what}], block with its state, e.g. "minecraft:oak_stairs[facing=north]"
async function add(list, file = FILE) {
  if (!list.length) return 0;
  let n = 0;
  await updateJSON(file, { fixtures: [] }, (f) => {
    const have = new Set(f.fixtures.map((x) => `${x.x},${x.y},${x.z}`));
    for (const x of list) if (!have.has(`${x.x},${x.y},${x.z}`)) { f.fixtures.push(x); have.add(`${x.x},${x.y},${x.z}`); n++; }
  });
  return n;
}

// the fixtures that are air now; blockAt(x, y, z) -> block or null (not loaded: skipped)
function missing(blockAt, file = FILE) {
  return readJSON(file, { fixtures: [] }).fixtures.filter((x) => blockAt(x.x, x.y, x.z)?.name === "air");
}

module.exports = { add, missing, FILE };
