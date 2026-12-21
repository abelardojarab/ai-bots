// Places where an NPC is meant to be deep underground, such as a mine
// stair or tunnel, from config/behaviors.json "deepZones": boxes with
// x1..x2, y1..y2 and z1..z2 in block coordinates, both ends included.
// The rescue round does not take an NPC home as fallen while it stands in
// one.

// Returns whether position (an entity position) is inside one of zones;
// false when zones is missing.
function inDeepZone(position, zones) {
  const x = Math.floor(position.x), y = Math.floor(position.y);
  const z = Math.floor(position.z);
  return (zones ?? []).some((zone) => x >= zone.x1 && x <= zone.x2
    && y >= zone.y1 && y <= zone.y2 && z >= zone.z1 && z <= zone.z2);
}

module.exports = { inDeepZone };
