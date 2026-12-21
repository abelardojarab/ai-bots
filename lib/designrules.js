// Rules a design (Map "x,y,z" -> block) must keep to be usable, and
// tidyDesign() to fix a design that breaks them. The construction lays
// a design's lowest layer into the site's ground; a floor sunk from
// that layer puts cells a layer under it, which then become the lowest.
// - no floor raised to a door's threshold (the wall over the door
//   blocks the step up);
// - villager workstations a villager can stand beside;
// - no lantern or torch standing on nothing;
// - a rail on stone beside a stair over a drop.
const { passable, floorBlock, flightSteps } = require("./floorplan");
const { STATION_NAMES } = require("./stations");

const STATIONS = new RegExp(`^minecraft:(${STATION_NAMES.join("|")})(\\[|$)`);
const STANDING_LIGHT = new RegExp("^minecraft:(lantern|soul_lantern|torch"
  + "|soul_torch)(\\[(?!.*hanging=true)|$)");
const DOOR_LOWER = /^minecraft:[a-z_]+_door\[(?=.*half=lower)/;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const AIR = "minecraft:air";
// stations put back on the floor at most (more is clutter)
const MAX_STATIONS = 4;
// solid sides that make a light's cell part of a roof or ceiling
const ROOF_SIDES = 3;
// a stair's rail: 2 fences high, as lib/railings.js has it (1 is only
// knee-high to someone on the next step), on a full stone block
const RAIL_BASE = "minecraft:stone_bricks";
const RAIL_FENCE = "minecraft:oak_fence";
// the way a stair flight climbs, by its facing
const AHEAD = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };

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

// Returns lookups on cells for a design whose layers from bottomY up
// stand on the ground of the site: at, openAt (a cell a villager can be
// in; one the design leaves out below bottomY is the site's ground),
// solidUnder, standable (room for a villager: two open cells on
// something solid), passage (an open cell between walls on opposite
// sides: a doorway, or a way one cell wide), doorway (a door, or such a
// gap).
function view(cells, bottomY) {
  const at = (x, y, z) => cells.get(key(x, y, z)) ?? AIR;
  const openAt = (x, y, z) => (y >= bottomY || cells.has(key(x, y, z)))
    && open(cells, x, y, z);
  const solidUnder = (x, y, z) => !openAt(x, y - 1, z);
  const standable = (x, y, z) => openAt(x, y, z) && openAt(x, y + 1, z)
    && solidUnder(x, y, z);
  const passage = (x, y, z) => openAt(x, y, z)
    && [[1, 0], [0, 1]].some(([dx, dz]) => !openAt(x + dx, y, z + dz)
      && !openAt(x - dx, y, z - dz));
  const doorway = (x, y, z) => DOOR_LOWER.test(at(x, y, z))
    || passage(x, y, z);
  return { at, openAt, solidUnder, standable, passage, doorway };
}

// Returns the cells at height y inside a design's walls that a design
// leaves open: those that open cells from beyond its edges do not
// reach (a door closes the way, as a wall does).
function insideCells(cells, { openAt, doorway }, y) {
  const xs = [], zs = [];
  for (const cellKey of cells.keys()) {
    const [x, , z] = parse(cellKey);
    xs.push(x);
    zs.push(z);
  }
  const [minX, maxX] = [Math.min(...xs) - 1, Math.max(...xs) + 1];
  const [minZ, maxZ] = [Math.min(...zs) - 1, Math.max(...zs) + 1];
  const way = (x, z) => openAt(x, y, z) && !doorway(x, y, z);
  const outside = new Set(), queue = [];
  for (let x = minX; x <= maxX; x++) queue.push([x, minZ], [x, maxZ]);
  for (let z = minZ; z <= maxZ; z++) queue.push([minX, z], [maxX, z]);
  while (queue.length) {
    const [x, z] = queue.pop();
    if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
    if (outside.has(`${x},${z}`) || !way(x, z)) continue;
    outside.add(`${x},${z}`);
    for (const [dx, dz] of SIDES) queue.push([x + dx, z + dz]);
  }
  const inside = [];
  for (let x = minX + 1; x < maxX; x++) {
    for (let z = minZ + 1; z < maxZ; z++) {
      if (way(x, z) && !outside.has(`${x},${z}`)) inside.push([x, y, z]);
    }
  }
  return inside;
}

// a bed, stairs or a ladder: a station beside one would be in the way
const IN_THE_WAY = /^minecraft:([a-z_]+_(bed|stairs)|ladder)(\[|$)/;
// blocks that face a way or are part of a bigger one, and chests: no
// wall to copy into a hole
const FURNITURE = /[[,](facing|part)=|chest|shulker_box/;

// Returns the height a villager stands at on the ground of a design as
// it is built: lib/construction.js lays a design's lowest layer into the
// site's ground, so a cell the design leaves out in or under that layer
// is ground.
function groundLevel(cells) {
  const heights = [...cells].filter(([, block]) => block !== AIR)
    .map(([cellKey]) => parse(cellKey)[1]);
  return Math.min(...heights) + 1;
}

// Moves each workstation a villager cannot reach (nothing under it, or
// no cell beside it to stand in) out of the way: its cell becomes the
// wall block beside it. Up to MAX_STATIONS of them go back on the
// ground floor (the ground inside, if the design builds no floor; never
// a higher one, which may be a roof), in an empty cell against a wall,
// not in a passage one cell wide and not beside a doorway (a door or a
// gap in a wall), a bed, stairs or a ladder, where they and the
// stations next to them can still be reached. Returns { removed,
// moved }: the stations taken out, and those put back.
function relocateStations(cells) {
  const level = groundLevel(cells);
  const lookups = view(cells, level);
  const { at, openAt, solidUnder, standable, passage, doorway } = lookups;
  const reachable = (x, y, z) => SIDES.some(([dx, dz]) =>
    standable(x + dx, y, z + dz));
  const lost = [];
  for (const [cellKey, block] of cells) {
    if (!STATIONS.test(block)) continue;
    const [x, y, z] = parse(cellKey);
    if (solidUnder(x, y, z) && reachable(x, y, z)) continue;
    lost.push([cellKey, block]);
  }
  fillStations(cells, lost.map(([cellKey]) => cellKey), at);
  const standing = groundFloor(cells, lookups, level);
  const floorSpots = [...standing.values()].filter(([x, y, z]) =>
    SIDES.some(([dx, dz]) => !openAt(x + dx, y, z + dz))
    && !passage(x, y, z)
    && !SIDES.some(([dx, dz]) => doorway(x + dx, y, z + dz)
      || IN_THE_WAY.test(at(x + dx, y, z + dz))));
  const pieces = () => pieceCount(standing, standable);
  // a spot fits when it is empty, and once the station is in it the
  // station and every station beside it still have standing room (no
  // spot stands on another: a spot must be open, while a spot over it
  // would need that lower cell solid), and the floor is not cut in two
  const fits = (block, [x, y, z]) => {
    const spotKey = key(x, y, z);
    const was = cells.get(spotKey);
    if ((was ?? AIR) !== AIR) return false;
    const whole = pieces();
    cells.set(spotKey, block);
    const usable = [[0, 0], ...SIDES].every(([dx, dz]) =>
      !STATIONS.test(at(x + dx, y, z + dz)) || reachable(x + dx, y, z + dz))
      && pieces() <= whole;
    if (usable) return true;
    if (was === undefined) cells.delete(spotKey);
    else cells.set(spotKey, was);
    return false;
  };
  let moved = 0;
  for (const [, block] of lost.slice(0, MAX_STATIONS)) {
    if (!floorSpots.some((spot) => fits(block, spot))) break;
    moved++;
  }
  return { removed: lost.length, moved };
}

// Returns the ground floor of cells as a Map "x,y,z" -> [x, y, z]: the
// cells a villager can stand in at ground level (lookups from view()),
// on a block of the design or on the site's ground inside its walls. A
// design with none gets no station back: a higher floor may be a roof.
function groundFloor(cells, lookups, level) {
  return new Map([...cells.keys()].map(parse)
    .filter(([, y]) => y + 1 === level)
    .map(([x, y, z]) => [x, y + 1, z])
    .concat(insideCells(cells, lookups, level))
    .filter(([x, y, z]) => lookups.standable(x, y, z))
    .map((spot) => [spot.join(","), spot]));
}

// Returns how many pieces the cells of floor (a Map from groundFloor())
// still free to stand in make, joined side by side.
function pieceCount(floor, standable) {
  const left = new Set([...floor.keys()]
    .filter((spotKey) => standable(...parse(spotKey))));
  let count = 0;
  for (const start of left) {
    count++;
    const queue = [start];
    left.delete(start);
    while (queue.length) {
      const [x, y, z] = parse(queue.pop());
      for (const [dx, dz] of SIDES) {
        if (left.delete(key(x + dx, y, z + dz))) {
          queue.push(key(x + dx, y, z + dz));
        }
      }
    }
  }
  return count;
}

// Returns the wall blocks beside a cell (at looks a cell up): plain
// building blocks a floor could be made of, not a workstation or
// furniture, which a filled cell must not copy.
function wallsBeside(at, cellKey) {
  const [x, y, z] = parse(cellKey);
  return SIDES.map(([dx, dz]) => at(x + dx, y, z + dz))
    .filter((name) => floorBlock(name) && !STATIONS.test(name)
      && !IN_THE_WAY.test(name) && !FURNITURE.test(name));
}

// Gives each cell in keys (stations being taken out) the block of a
// wall beside it, taking a neighbour filled in an earlier round when
// that is the only wall, so that stations side by side leave no hole;
// a cell with no wall around it at all becomes air.
function fillStations(cells, keys, at) {
  const pending = new Set(keys);
  while (pending.size) {
    const filled = [...pending]
      .map((cellKey) => [cellKey, wallsBeside(at, cellKey)[0]])
      .filter(([, block]) => block);
    for (const [cellKey, block] of filled) {
      cells.set(cellKey, block);
      pending.delete(cellKey);
    }
    if (!filled.length) break;
  }
  for (const cellKey of pending) cells.set(cellKey, AIR);
}

// Fixes each standing lantern or torch with nothing under it. One set
// into a roof or ceiling (solid on ROOF_SIDES sides or more, a light
// found set into it counting as solid for the lights beside it) gives
// its cell back to the roof; a lantern then hangs under it if that cell
// is empty (it never replaces a door or another block). Otherwise a
// lantern under a block hangs from it. Anything else is left out:
// torches cannot hang. Every light is judged on the design as it was
// before any of them changed, so the order of the cells does not
// matter. Returns { hung, dropped }.
function fixFloatingLights(cells) {
  const before = new Map(cells);
  const { at, solidUnder } = view(before, groundLevel(before));
  const lights = [...before.keys()].filter((cellKey) =>
    STANDING_LIGHT.test(before.get(cellKey)) && !solidUnder(...parse(cellKey)));
  // the lights set into a roof, each with the block it gives back, found
  // in rounds so that lights side by side leave no hole
  const roofOf = new Map();
  for (;;) {
    const found = lights.filter((cellKey) => !roofOf.has(cellKey))
      .map((cellKey) => {
        const [x, y, z] = parse(cellKey);
        return [cellKey, wallsBeside(at, cellKey).concat(SIDES
          .map(([dx, dz]) => roofOf.get(key(x + dx, y, z + dz)))
          .filter(Boolean))];
      })
      .filter(([, sides]) => sides.length >= ROOF_SIDES);
    if (!found.length) break;
    for (const [cellKey, sides] of found) roofOf.set(cellKey, sides[0]);
  }
  let hung = 0, dropped = 0;
  for (const cellKey of lights) {
    const block = before.get(cellKey);
    const [x, y, z] = parse(cellKey);
    const lantern = /lantern/.test(block);
    const hanging = block.replace(/\[.*$/, "") + "[hanging=true]";
    const roofBlock = roofOf.get(cellKey);
    if (!roofBlock && lantern && !open(before, x, y + 1, z)) {
      cells.set(cellKey, hanging);
      hung++;
      continue;
    }
    cells.set(cellKey, roofBlock ?? AIR);
    if (roofBlock && lantern && at(x, y - 1, z) === AIR) {
      cells.set(key(x, y - 1, z), hanging);
      hung++;
    } else {
      dropped++;
    }
  }
  return { hung, dropped };
}

// Rails each step of a stair flight (floorplan.flightSteps(): steps a
// person can walk up, not roof shingles) on each side with a drop of 2
// or more beside the step: a full stone block at the step's height and
// 2 fences on it, so the rail does not hang in the air. A fence the
// design has there already is kept and gets the block under it. All 3
// cells must else be empty and off every flight's path: a step and the
// 3 cells over it (feet, head, and the head stepping up), and the 3
// cells over the floor in front of the first step and past the last.
// Higher steps go first, so where two steps share a side cell (at a
// turn) the higher one's rail stands. Returns the count of step sides railed.
function railStairSides(cells) {
  const { openAt } = view(cells, groundLevel(cells));
  const get = (x, y, z) => cells.get(key(x, y, z)) ?? AIR;
  const box = { x1: Infinity, y1: Infinity, z1: Infinity,
    x2: -Infinity, y2: -Infinity, z2: -Infinity };
  for (const cellKey of cells.keys()) {
    const [x, y, z] = parse(cellKey);
    box.x1 = Math.min(box.x1, x);
    box.x2 = Math.max(box.x2, x);
    box.y1 = Math.min(box.y1, y);
    box.y2 = Math.max(box.y2, y);
    box.z1 = Math.min(box.z1, z);
    box.z2 = Math.max(box.z2, z);
  }
  const steps = flightSteps(get, box);
  // each step and the cells over it; in front of a step at y the floor is
  // at y - 1, past it at y (a flight's ends are walked from there)
  const path = new Set(steps.flatMap(({ x, y, z, facing }) => {
    const [dx, dz] = AHEAD[facing];
    return [key(x, y + 3, z)].concat([0, 1, 2].flatMap((dy) =>
      [key(x, y + dy, z), key(x - dx, y + dy, z - dz),
        key(x + dx, y + 1 + dy, z + dz)]));
  }));
  const free = (x, y, z) => empty(cells, x, y, z) && !path.has(key(x, y, z));
  const railable = (x, y, z) => free(x, y, z)
    || /_fence(\[|$)/.test(get(x, y, z));
  let railed = 0;
  for (const { x, y, z, facing } of steps.sort((a, b) => b.y - a.y)) {
    const [dx, dz] = AHEAD[facing];
    for (const [sx, sz] of [[x + dz, z + dx], [x - dz, z - dx]]) {
      if (!openAt(sx, y - 1, sz)) continue;
      if (!free(sx, y, sz)
        || ![1, 2].every((dy) => railable(sx, y + dy, sz))) continue;
      cells.set(key(sx, y, sz), RAIL_BASE);
      for (const dy of [1, 2]) {
        if (free(sx, y + dy, sz)) cells.set(key(sx, y + dy, sz), RAIL_FENCE);
      }
      railed++;
    }
  }
  return railed;
}

// Applies every rule to cells, in place. Returns the count each rule
// reports: sunk, the floor cells sunk; removed and moved, the stations
// taken out and those put back; hung and dropped, the lights hung or
// left out; railed, the step sides railed.
function tidyDesign(cells) {
  return {
    sunk: sinkRaisedFloors(cells),
    ...relocateStations(cells),
    ...fixFloatingLights(cells),
    railed: railStairSides(cells),
  };
}

module.exports = { tidyDesign };
