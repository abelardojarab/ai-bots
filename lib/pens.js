// The animal pens: which fence stands where, which kinds of animal live
// in each, and its gate to the street (behaviors.animalPens.pens).
// A pen is { types, x1, z1, x2, z2, gate: [x, z] }: x1..z2 is its fence.
const { rcon } = require("./core");
const { uuidsOf } = require("./carts");

const FENCE = "minecraft:oak_fence";
const SOIL = new RegExp("^(dirt|grass_block|coarse_dirt|rooted_dirt"
  + "|podzol|mycelium|dirt_path|farmland|gravel|sand|red_sand|mud)$");

// what an animal climbs and, beside the fence, jumps over it from
const STEP = new RegExp("^(hay_block|(water_)?cauldron|composter|barrel"
  + "|chest|.*_slab|.*_stairs)$");

// Returns the state of a pen's gate: it opens along the way through.
function gateState(pen) {
  const [, z] = pen.gate;
  const facing = z === pen.z1 ? "north" : z === pen.z2 ? "south"
    : pen.gate[0] === pen.x1 ? "west" : "east";
  return `minecraft:oak_fence_gate[facing=${facing}]`;
}

// Returns Map "x,z" -> block for the fences and gates of pens.
function fences(pens) {
  const cells = new Map();
  for (const { x1, z1, x2, z2 } of pens) {
    for (let x = x1; x <= x2; x++) {
      for (let z = z1; z <= z2; z++) {
        if (x > x1 && x < x2 && z > z1 && z < z2) continue;
        cells.set(`${x},${z}`, FENCE);
      }
    }
  }
  for (const pen of pens) cells.set(pen.gate.join(","), gateState(pen));
  return cells;
}

// Returns the middle of a pen.
const center = ({ x1, z1, x2, z2 }) =>
  ({ x: (x1 + x2 + 1) / 2, z: (z1 + z2 + 1) / 2 });

// Returns whether a position is on the inner side of pen's fence. The rails
// are thin: from 0.375 to 0.625 in their block.
const inside = (pen, { x, z }) => x > pen.x1 + 0.625 && x < pen.x2 + 0.375
  && z > pen.z1 + 0.625 && z < pen.z2 + 0.375;

// Returns what to change so that the pens stand as planned:
// [{ x, y, z, block }]. at(x, y, z) returns a block's name, or undefined
// when it is not loaded.
function repairs(pens, y, at) {
  const planned = fences(pens), todo = [];
  for (const [key, block] of planned) {
    const [x, z] = key.split(",").map(Number);
    const name = at(x, y, z), wanted = block.match(/:(\w+)/)[1];
    if (name !== undefined && name !== wanted) todo.push({ x, y, z, block });
  }
  // a second fence around the pens shuts the gates
  for (const [x, z] of apron(pens, planned)) {
    if (/_fence$/.test(at(x, y, z) ?? "")) {
      todo.push({ x, y, z, block: "minecraft:air" });
    }
  }
  // soil in a pen and other steps beside its fence, from which animals
  // jump out, and fences inside, between which they get stuck
  for (const { x1, z1, x2, z2 } of pens) {
    for (let x = x1 + 1; x < x2; x++) {
      for (let z = z1 + 1; z < z2; z++) {
        const name = at(x, y, z) ?? "";
        const atFence = x === x1 + 1 || x === x2 - 1 || z === z1 + 1
          || z === z2 - 1;
        if (SOIL.test(name) || /_fence(_gate)?$/.test(name)
          || (atFence && STEP.test(name))) {
          todo.push({ x, y, z, block: "minecraft:air" });
        }
      }
    }
  }
  return todo;
}

// Returns whether a cell is in one of the pens or on its fence.
function inPens(pens, x, z) {
  return pens.some((pen) => x >= pen.x1 && x <= pen.x2
    && z >= pen.z1 && z <= pen.z2);
}

// Returns the cells ([x, z]) right outside the pens' common fence; planned
// is fences(pens).
function apron(pens, planned) {
  const cells = [];
  for (const key of planned.keys()) {
    const [x, z] = key.split(",").map(Number);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const cell = [x + dx, z + dz];
      if (!inPens(pens, ...cell)) cells.push(cell);
    }
  }
  return cells;
}

// Takes every animal in and around the pens to the pen of its kind,
// unless it is there: strays, the mixed and those stuck in a fence. area
// is { x, y, z, radius }; busy(uuid) returns whether to leave one alone.
// Returns how many it moved.
async function sort(pens, area, busy, io = { rcon }) {
  let moved = 0;
  for (const pen of pens) {
    const middle = center(pen), to = `${middle.x} ${area.y} ${middle.z}`;
    for (const type of pen.types) {
      const uuids = uuidsOf(await io.rcon(`execute positioned ${area.x} `
        + `${area.y} ${area.z} as @e[type=minecraft:${type},`
        + `distance=..${area.radius}] run data get entity @s UUID`));
      for (const uuid of uuids) {
        const reply = String(await io.rcon(`data get entity ${uuid} Pos`));
        const [x, , z] = (reply.match(/-?\d[\d.E-]*(?=d)/g) ?? [])
          .map(Number);
        if (z === undefined || inside(pen, { x, z })) continue;
        if (await busy(uuid)) continue;
        await io.rcon(`tp ${uuid} ${to}`);
        moved++;
      }
    }
  }
  return moved;
}

// Shuts the gates of pens that stand open with nobody within 3 blocks of
// them. y is the height of the gates. Returns how many.
async function shutGates(pens, y, io = { rcon }) {
  let shut = 0;
  for (const pen of pens) {
    const [x, z] = pen.gate, at = `${x} ${y} ${z}`;
    const reply = await io.rcon(`execute positioned ${at} unless entity `
      + `@a[distance=..3] if block ${at} minecraft:oak_fence_gate[open=true] `
      + `run setblock ${at} ${gateState(pen)}`);
    if (/Changed/i.test(String(reply))) shut++;
  }
  return shut;
}

module.exports = { center, inPens, repairs, sort, shutGates };
