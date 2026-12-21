// Where a villager's workstation goes: at its home, never in the plaza or wherever it happened to stand.
//  - within `radius` blocks of its bed, on the bed's floor level (inside its house, as a player would put it);
//  - on a solid floor: not water, a path, a street, farmland, a slab, a stair or a carpet;
//  - nothing wet: no water or lava in the spot, under it, above it or beside it;
//  - out of the way: not next to a door or a bed, with room beside it for the villager to stand.
// is(what, x, y, z) -> bool answers "is the block at x y z <what>"; what is a block id or a #tag.
const DRY_AROUND = [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
const NEAR = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const BAD_FLOOR = ["minecraft:water", "minecraft:lava", "minecraft:dirt_path", "minecraft:farmland", "minecraft:polished_andesite",
  "#minecraft:slabs", "#minecraft:stairs", "#minecraft:wool_carpets", "#minecraft:leaves", "#minecraft:air"];

async function spotOk(is, x, y, z) {
  if (!(await is("#minecraft:air", x, y, z))) return null;
  for (const f of BAD_FLOOR) if (await is(f, x, y - 1, z)) return null;
  for (const [dx, dy, dz] of DRY_AROUND) {
    if (await is("minecraft:water", x + dx, y + dy, z + dz) || await is("minecraft:lava", x + dx, y + dy, z + dz)) return null;
  }
  for (const [dx, dz] of NEAR) {
    if (await is("#minecraft:doors", x + dx, y, z + dz) || await is("#minecraft:beds", x + dx, y, z + dz)) return null;
  }
  // room for the villager next to it
  for (const [dx, dz] of NEAR.slice(0, 4)) {
    if (await is("#minecraft:air", x + dx, y, z + dz) && await is("#minecraft:air", x + dx, y + 1, z + dz)) return { x, y, z, stand: { x: x + dx, y, z: z + dz } };
  }
  return null;
}

// the nearest good spot to the bed, nearest first
async function stationSpot(bed, is, radius = 4) {
  if (!bed) return null;
  const rings = [];
  for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) if (dx || dz) rings.push([dx, dz]);
  rings.sort((a, b) => Math.max(Math.abs(a[0]), Math.abs(a[1])) - Math.max(Math.abs(b[0]), Math.abs(b[1])) || Math.abs(a[0]) + Math.abs(a[1]) - Math.abs(b[0]) - Math.abs(b[1]));
  for (const [dx, dz] of rings) {
    const r = await spotOk(is, bed.x + dx, bed.y, bed.z + dz);
    if (r) return r;
  }
  return null;
}

// a `block` station already within `radius` of the bed, with room beside it: {x, y, z, stand}, or null
async function existingStation(bed, block, is, radius = 4) {
  if (!bed) return null;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) {
    const x = bed.x + dx, y = bed.y + dy, z = bed.z + dz;
    if (!(await is(block, x, y, z))) continue;
    for (const [ax, az] of NEAR.slice(0, 4)) {
      if (await is("#minecraft:air", x + ax, y, z + az) && await is("#minecraft:air", x + ax, y + 1, z + az)) return { x, y, z, stand: { x: x + ax, y, z: z + az } };
    }
  }
  return null;
}

// the workstation blocks, by bare name (lib/designrules.js reads them)
const STATION_NAMES = ["composter", "lectern", "barrel", "smoker",
  "blast_furnace", "cartography_table", "brewing_stand", "fletching_table",
  "cauldron", "water_cauldron", "lava_cauldron", "powder_snow_cauldron",
  "stonecutter", "loom", "smithing_table", "grindstone"];

module.exports = {
  spotOk, stationSpot, existingStation, BAD_FLOOR, STATION_NAMES,
};
