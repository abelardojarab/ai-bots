// Gaps in the town's paths: the cells that would make a path continuous.
//  - holes: one or two missing cells in a straight run (a path cell on both sides);
//  - kinks: two path cells that touch only at a corner (a diagonal step people cannot walk straight along): one of the
//    two corner cells is added, the one with more path around it.
// cells: [[x, y, z]] -> [[x, y, z]] (y from the neighbour path cell)
function pathGaps(cells) {
  const at = new Map(cells.map(([x, y, z]) => [`${x},${z}`, y]));
  const has = (x, z) => at.has(`${x},${z}`);
  const out = new Map();
  const add = (x, z, y) => { if (!has(x, z) && !out.has(`${x},${z}`)) out.set(`${x},${z}`, [x, y, z]); };
  for (const [x, y, z] of cells) {
    for (const [dx, dz] of [[1, 0], [0, 1]]) {
      // hole of one: path at +2, nothing at +1
      if (!has(x + dx, z + dz) && has(x + 2 * dx, z + 2 * dz)) add(x + dx, z + dz, y);
      // hole of two: path at +3, nothing at +1 and +2
      if (!has(x + dx, z + dz) && !has(x + 2 * dx, z + 2 * dz) && has(x + 3 * dx, z + 3 * dz)) { add(x + dx, z + dz, y); add(x + 2 * dx, z + 2 * dz, y); }
    }
    for (const [dx, dz] of [[1, 1], [1, -1]]) {
      if (!has(x + dx, z + dz) || has(x + dx, z) || has(x, z + dz)) continue;
      const around = (cx, cz) => [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([a, b]) => has(cx + a, cz + b)).length;
      const [cx, cz] = around(x + dx, z) >= around(x, z + dz) ? [x + dx, z] : [x, z + dz];
      add(cx, cz, y);
    }
  }
  return [...out.values()];
}

module.exports = { pathGaps };
