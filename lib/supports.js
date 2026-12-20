// Vertical support: nothing hangs in the air. Any raised part of a structure (a floor, a stair, a walkway, a bridge)
// that is 3 or more blocks above the ground gets a pillar under it, so that every raised column is within
// spacing - 1 blocks of a pillar or of a part that stands on the ground.
//
// overhang: [{x, z, under}]: raised columns; `under` is the y of their lowest block
// supported: [{x, z}]: columns that already reach the ground
// returns [{x, z, under}]: the columns to put a pillar under (from the ground up to under - 1)
function pillarColumns(overhang, supported, spacing = 4) {
  const near = (a, list) => list.some((b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z)) < spacing);
  const have = [...supported];
  const out = [];
  // walk outwards from what already stands, so the pillars are evenly spaced along the structure
  const dist = (a) => have.length ? Math.min(...have.map((b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z)))) : 0;
  const todo = [...overhang].sort((a, b) => dist(a) - dist(b) || a.x - b.x || a.z - b.z);
  for (const c of todo) {
    if (near(c, have)) continue;
    out.push(c); have.push(c);
  }
  return out;
}

module.exports = { pillarColumns };
