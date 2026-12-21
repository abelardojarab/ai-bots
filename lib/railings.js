// Railings for stairs, ramps and raised walkways, so nobody falls off:
//  - every walking surface with a drop of 2 or more beside it gets a fence on that side;
//  - the fence is 2 blocks high (a 1-high fence beside a stair is only knee-high to someone on the next step);
//  - neighbouring fence columns always overlap in height, so a rail that climbs with a stair is one continuous rail
//    with no openings between its steps (fences only join sideways, at the same height);
//  - lanterns never stand in the rail: they go on top of it;
//  - a full block (its base) goes under a fence, so a stair's rail is a row
//    of blocks along its steps with fences on top; the one exception is a
//    fence over a lower walkway's head room, which stays open.
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// surface: Map "x,z" -> y of the top block people walk on (they stand at y + 1)
// groundAt(x, z) -> y of the top block below a spot that is not part of the surface
// returns [{x, z, from, to, base}]: fence from y `from` to y `to`, both
// included, on a full block at y `base`; base is null when the fence stands
// on the ground, or when the block would be where someone walks on a lower
// surface (its feet, its head, or its head stepping up: 3 cells over it)
function railColumns(surface, groundAt) {
  const cols = new Map();
  for (const [k, top] of surface) {
    const [x, z] = k.split(",").map(Number);
    for (const [dx, dz] of SIDES) {
      const nk = `${x + dx},${z + dz}`;
      const other = surface.has(nk) ? surface.get(nk) : groundAt(x + dx, z + dz);
      if (top - other < 2) continue;                       // a step or level ground: no rail
      if (surface.has(nk) && surface.get(nk) > top) continue;
      const c = cols.get(nk) ?? { x: x + dx, z: z + dz, from: Infinity, to: -Infinity };
      c.from = Math.min(c.from, top + 1); c.to = Math.max(c.to, top + 2);
      cols.set(nk, c);
    }
  }
  // no openings: a rail column reaches at least up to its neighbour's bottom and down to its neighbour's top
  for (let pass = 0; pass < 4; pass++) {
    for (const c of cols.values()) for (const [dx, dz] of SIDES) {
      const n = cols.get(`${c.x + dx},${c.z + dz}`);
      if (!n) continue;
      if (c.to < n.from) c.to = n.from;
      if (c.from > n.to) c.from = n.to;
    }
  }
  return [...cols.values()].map((column) => {
    const lower = surface.get(`${column.x},${column.z}`);
    const clear = lower === undefined ? groundAt(column.x, column.z)
      : lower + 3;
    const base = column.from - 1;
    return { ...column, base: base > clear ? base : null };
  });
}

module.exports = { railColumns };
