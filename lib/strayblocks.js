// Blocks that lie where nobody would put them:
// - soil that an enderman dropped: one loose block on a floor, on a roof
//   or on the flat street. NPCs and players do not build with those;
// - a workstation or soil right before or behind a door: it is in the
//   way, or serves as a step.
// at(x, y, z) returns a block's name without minecraft:, or undefined
// when it is not loaded.
const STREET_Y = 69;
const AIR = /^(air|cave_air|light)$/;
// the soil among the blocks an enderman picks up
const SOIL = new RegExp("^(dirt|grass_block|coarse_dirt|rooted_dirt"
  + "|podzol|mycelium|mud|gravel|sand|red_sand)$");
// what soil lies on in nature
const GROUND = new RegExp("^(dirt|grass_block|coarse_dirt|rooted_dirt"
  + "|podzol|mycelium|mud|gravel|sand|red_sand|clay|moss_block|dirt_path"
  + "|farmland|stone|andesite|diorite|granite|tuff|deepslate|sandstone"
  + "|red_sandstone|snow_block|water|air|.*_ore|.*_leaves|.*_log)$");
// no barrel: it may hold something
const STATION = new RegExp("^(smoker|blast_furnace|loom|composter|lectern"
  + "|cartography_table|fletching_table|grindstone|smithing_table"
  + "|stonecutter|brewing_stand)$");
const PLANT = new RegExp("^(short_grass|tall_grass|fern|.*tulip|poppy"
  + "|dandelion|.*orchid|allium|azure_bluet|oxeye_daisy|cornflower"
  + "|lily_of_the_valley)$");
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const AHEAD = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };

// Returns whether the block at x y z is soil an enderman dropped; false
// when a block next to it is not loaded.
function dropped(x, y, z, at) {
  if (!SOIL.test(at(x, y, z) ?? "")) return false;
  // something on it: a planter
  if (!AIR.test(at(x, y + 1, z) ?? "")) return false;
  const sides = SIDES.map(([dx, dz]) => at(x + dx, y, z + dz));
  if (sides.some((name) => name === undefined || SOIL.test(name))) {
    return false;
  }
  const under = at(x, y - 1, z);
  if (under === undefined) return false;
  if (!GROUND.test(under)) return true;
  // on the ground only where it is flat: a hill has such lumps too
  return y === STREET_Y && SIDES.every(([dx, dz], index) =>
    (AIR.test(sides[index]) || PLANT.test(sides[index]))
    && !AIR.test(at(x + dx, y - 1, z + dz) ?? "air"));
}

// Returns the cells right before and behind doors ({ x, y, z, facing },
// lower halves) that a workstation or soil fills, each once:
// [{ x, y, z, name }]. A door without a known facing is left out.
function atDoors(doors, at) {
  const found = new Map();
  for (const { x, y, z, facing } of doors) {
    if (!AHEAD[facing] || !/_door$/.test(at(x, y, z) ?? "")) continue;
    const [dx, dz] = AHEAD[facing];
    for (const side of [1, -1]) {
      const cell = [x + dx * side, y, z + dz * side];
      const name = at(...cell) ?? "";
      const soil = SOIL.test(name) && AIR.test(at(cell[0], y + 1, cell[2])
        ?? "");
      if (soil || STATION.test(name)) {
        found.set(cell.join(","), { x: cell[0], y, z: cell[2], name });
      }
    }
  }
  return [...found.values()];
}

// Returns the parts of a box { x1, z1, x2, z2 } that lie in one chunk
// each, in the same form: a chunk is loaded as a whole, or not at all.
const CHUNK = 16;
function chunks({ x1, z1, x2, z2 }) {
  const parts = [], start = (value) => Math.floor(value / CHUNK) * CHUNK;
  for (let x = start(x1); x <= x2; x += CHUNK) {
    for (let z = start(z1); z <= z2; z += CHUNK) {
      parts.push({ x1: Math.max(x, x1), z1: Math.max(z, z1),
        x2: Math.min(x + CHUNK - 1, x2), z2: Math.min(z + CHUNK - 1, z2) });
    }
  }
  return parts;
}

module.exports = { dropped, atDoors, chunks, SOIL, STATION };
