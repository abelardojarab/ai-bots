// Rules a design (Map "x,y,z" -> block) must keep to be usable, and
// tidyDesign() to fix a design that breaks them. The construction lays
// a design's lowest layer into the site's ground; a floor sunk from
// that layer puts cells a layer under it, which then become the lowest.
// - no floor raised to a door's threshold (the wall over the door
//   blocks the step up).
const { passable } = require("./floorplan");

const DOOR_LOWER = /^minecraft:[a-z_]+_door\[(?=.*half=lower)/;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const AIR = "minecraft:air";

const key = (x, y, z) => `${x},${y},${z}`;
const parse = (cellKey) => cellKey.split(",").map(Number);
// Returns whether a villager can stand in the cell (no block, or one
// that is passable, such as a door or a carpet).
const open = (cells, x, y, z) => passable(cells.get(key(x, y, z)) ?? AIR);
const empty = (cells, x, y, z) => (cells.get(key(x, y, z)) ?? AIR) === AIR;

// Returns the sides a door opens onto: the two along its facing, or
// all four for a door a design gives no facing (it could open either
// way).
function doorWays(door) {
  const facing = door.match(/facing=(north|south|east|west)/)?.[1];
  if (!facing) return SIDES;
  return /north|south/.test(facing) ? [[0, 1], [0, -1]] : [[1, 0], [-1, 0]];
}

// Sinks by one block each floor raised to the height of a door's
// threshold: the solid cells at that height with nothing over or under
// them (sinking never overwrites a block or leaves one standing on
// air), joined to a cell the door opens onto (in front or behind; any
// side for a door with no facing). When a bottom-layer floor sinks,
// the rest of the bottom layer gets a footing under it so the walls
// stay joined to the floor (doors and other open blocks get the floor
// block). Returns the count of cells sunk.
function sinkRaisedFloors(cells) {
  // every floor is found on the design as it was, then all are sunk, so
  // doors at neighbouring heights cannot sink a floor twice
  const toSink = new Set();
  for (const [doorKey, block] of cells) {
    if (!DOOR_LOWER.test(block)) continue;
    const [x, y, z] = parse(doorKey);
    for (const [dx, dz] of doorWays(block)) {
      const queue = [[x + dx, z + dz]];
      while (queue.length) {
        const [cx, cz] = queue.pop();
        const floorKey = key(cx, y, cz);
        if (toSink.has(floorKey) || open(cells, cx, y, cz)) continue;
        if (!empty(cells, cx, y + 1, cz) || !empty(cells, cx, y - 1, cz)) {
          continue;
        }
        toSink.add(floorKey);
        for (const [sx, sz] of SIDES) queue.push([cx + sx, cz + sz]);
      }
    }
  }
  // the bottom layer: y 0, or wherever the design's lowest block is
  const bottom = Math.min(...[...cells].filter(([, block]) => block !== AIR)
    .map(([cellKey]) => parse(cellKey)[1]));
  // the bottom layer before any sinks: a floor sunk into it from above
  // is no part of it
  const footed = [...cells].filter(([cellKey, block]) => block !== AIR
    && parse(cellKey)[1] === bottom);
  let floorBlock = null;
  for (const floorKey of toSink) {
    const [cx, y, cz] = parse(floorKey);
    const underKey = key(cx, y - 1, cz);
    cells.set(underKey, cells.get(floorKey));
    cells.set(floorKey, AIR);
    if (y === bottom) floorBlock ??= cells.get(underKey);
  }
  if (!floorBlock) return toSink.size;
  // nothing is under the bottom layer: it is the lowest
  for (const [cellKey, block] of footed) {
    const [x, y, z] = parse(cellKey);
    cells.set(key(x, y - 1, z), passable(block) ? floorBlock : block);
  }
  return toSink.size;
}

// Applies every rule to cells, in place. Returns the count each rule
// reports: sunk, the floor cells sunk.
function tidyDesign(cells) {
  return {
    sunk: sinkRaisedFloors(cells),
  };
}

module.exports = { tidyDesign };
