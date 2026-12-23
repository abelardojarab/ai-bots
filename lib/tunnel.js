// What makes a dug mine tunnel safe to walk and ride: a floor, fences
// where a side opens into a cave, lights that hang on something, and rails.
// lib/npc/stewardship.js digs the tunnel and sets the blocks.

// a powered rail on a redstone block this often keeps a cart rolling
const POWER_EVERY = 10;

// Returns the blocks to set in tunnel cell number cell as
// [side, up, block]: side 0 is the tunnel, 1 and -1 its two walls, and up
// counts from the feet. solid says what is there: { floor,
// 1: { feet, head }, "-1": ... }, each true for a block that holds.
// direction is the way the tunnel is dug.
// - floor: filler where there is none
// - a side open at foot level: a fence on planks
// - every lightEvery cells: a torch on a wall that holds it, else a lantern
//   beside the tunnel
// - with rails: track, and every POWER_EVERY cells a powered rail on a
//   redstone block, which is the floor there; cell 0 is the mine station's
//   stop, whose powered rail only its button powers
function tunnelFittings(cell, solid, { direction, lightEvery, filler, rails }) {
  const out = [];
  const powered = rails && cell > 0 && cell % POWER_EVERY === 0;
  if (powered) out.push([0, -1, "redstone_block"]);
  else if (!solid.floor) out.push([0, -1, filler]);
  for (const side of [1, -1]) {
    if (solid[side].feet) continue;
    out.push([side, -1, "spruce_planks"], [side, 0, "spruce_fence"]);
  }
  if (cell % lightEvery === 0) {
    const wall = [1, -1].find((side) => solid[side].head);
    out.push(wall ? [0, 1, `wall_torch[facing=${awayFrom(wall, direction)}]`]
      : [1, 1, "lantern"]);
  }
  if (rails) {
    const shape = /east|west/.test(direction) ? "east_west" : "north_south";
    out.push([0, 0, cell % POWER_EVERY ? `rail[shape=${shape}]`
      : `powered_rail[shape=${shape},powered=${powered}]`]);
  }
  return out;
}

// Returns the way a torch faces on wall side (1 or -1) of a tunnel dug in
// direction. Side 1 is north of a tunnel along x and west of one along z
// when it is dug west or north, and the other way round otherwise.
function awayFrom(side, direction) {
  const dug = /west|north/.test(direction) ? 1 : -1;
  const positive = side * dug > 0;
  if (/east|west/.test(direction)) return positive ? "south" : "north";
  return positive ? "east" : "west";
}

module.exports = { tunnelFittings };
