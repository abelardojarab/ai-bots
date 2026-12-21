// Decorations that float: a lantern, chain, lamp or rod with nothing
// holding it looks wrong in town. The game keeps such a block when the
// block it hung from is broken, or when a command set it in the air. The
// maintenance round takes them down, or hangs a lantern back from the
// block over it with chains. A lantern with a block on its other side is
// turned to it instead.
//
// at(x, y, z) returns { name, properties, solid } for a block (name
// without the minecraft: prefix, properties as mineflayer's getProperties
// gives them, solid false for one that can be walked through, such as
// water, a plant, a torch or a sign), or undefined when it is not
// loaded. A decoration whose support (the cell it needs, or the run of
// chains it hangs from) reaches an unloaded block is never reported: it
// may be held there.

const AIR = /^(air|cave_air|void_air|light)$/;
// sea_lantern is a full block, not a lantern
const LANTERN = /^(soul_|.*copper_)?lantern$/;
const CHAIN = /^(iron_|.*copper_)?chain$/;
const ROD = /^(end_rod|.*lightning_rod)$/;
const LAMP = new RegExp("^(redstone_lamp|sea_lantern|glowstone"
  + "|.*froglight|.*copper_bulb)$");
// the blocks the rule covers
const DECOR = new RegExp([LANTERN, CHAIN, ROD, LAMP]
  .map((rule) => rule.source).join("|"));
const STEP = {
  up: [0, 1, 0], down: [0, -1, 0], north: [0, 0, -1], south: [0, 0, 1],
  east: [1, 0, 0], west: [-1, 0, 0],
};
const AXIS = { x: STEP.east, y: STEP.up, z: STEP.south };
// how far a chain run is followed, and how high over a hanging lantern
// a block may be for chains to reach it
const RUN = 64, REACH = 4;

const back = (step) => step.map((delta) => -delta);
const sameAxis = (one, two) =>
  one.every((delta, index) => Math.abs(delta) === Math.abs(two[index]));
// Returns true when either end holds, false when both hold nothing, and
// undefined when that is not known.
function either(one, two) {
  if (one === true || two === true) return true;
  return one === false && two === false ? false : undefined;
}

// Returns whether the block at x y z holds what touches it from the
// other side of step: false for air, true for any other block,
// undefined when not loaded or after RUN chains. A lantern holds nothing
// (it is held itself). A chain along step holds as the run goes on
// along step; a chain across step holds when either end of its own run
// does. After one turn, a second chain across is not followed
// (undefined), so crossing chains cannot loop.
function holds(x, y, z, step, at, turned = false) {
  for (let count = 0; count < RUN; count++) {
    const block = at(x, y, z);
    if (block === undefined) return undefined;
    const { name, properties = {} } = block;
    if (AIR.test(name) || LANTERN.test(name)) return false;
    if (!CHAIN.test(name)) return true;
    const axis = AXIS[properties.axis] ?? STEP.up;
    if (!sameAxis(axis, step)) {
      if (turned) return undefined;
      return either(holds(x + axis[0], y + axis[1], z + axis[2], axis, at,
        true), holds(x - axis[0], y - axis[1], z - axis[2], back(axis), at,
        true));
    }
    x += step[0]; y += step[1]; z += step[2];
  }
  return undefined;
}

// Returns whether a lantern can be fixed to the block at x y z, which is
// step away from it: one that holds (holds()), is solid and does not
// float itself.
function carries(x, y, z, step, at) {
  return holds(x, y, z, step, at) === true && at(x, y, z).solid !== false
    && floating(x, y, z, at) === null;
}

// Returns how a hanging lantern that floats is fixed: chains up to a
// block that carries it (carries()), when one is 2 to REACH
// blocks over it with air between; else removed.
function chainUp(x, y, z, at) {
  for (let up = 1; up <= REACH; up++) {
    const name = at(x, y + up, z)?.name;
    if (name !== undefined && AIR.test(name)) continue;
    // the cell right over a floating lantern holds nothing, so a block
    // that holds is 2 or more over it
    if (carries(x, y + up, z, STEP.up, at)) {
      return { fix: "chain", chains: up - 1 };
    }
    break;
  }
  return { fix: "remove" };
}

// Returns how a floating lantern with a block on its other side is
// fixed: turned to it, set being its block state with the new hanging
// and the rest kept. other: whether the block there carries it
// (carries()). Returns undefined when it does not.
function flip(name, properties, hanging, other) {
  if (!other) return undefined;
  const state = Object.entries({ ...properties, hanging })
    .map(([key, value]) => `${key}=${value}`).join(",");
  return { fix: "flip", set: `minecraft:${name}[${state}]` };
}

// Returns { x, y, z, block, reason, fix } when the decoration at x y z
// floats, else null (held, not a decoration, or not known). fix is
// "remove", "flip" with set (see flip(); it wins over the others), or
// "chain" with chains: how many to set over it. A lantern
// hangs from (hanging=true) or stands on the block next to it, a chain
// is held at either end of its run, a rod by the block behind it
// (opposite facing), and a lamp, a full block, by any of its six sides.
function floating(x, y, z, at) {
  const block = at(x, y, z);
  if (!block || !DECOR.test(block.name)) return null;
  const { name, properties = {} } = block;
  const held = (step) => holds(x + step[0], y + step[1], z + step[2],
    step, at);
  const report = (reason, fix = { fix: "remove" }) =>
    ({ x, y, z, block: name, reason, ...fix });
  if (LANTERN.test(name)) {
    if (String(properties.hanging) === "true") {
      return held(STEP.up) === false
        ? report("hangs from nothing", flip(name, properties, false,
          carries(x, y - 1, z, STEP.down, at)) ?? chainUp(x, y, z, at)) : null;
    }
    return held(STEP.down) === false ? report("stands on nothing",
      flip(name, properties, true, carries(x, y + 1, z, STEP.up, at))) : null;
  }
  if (CHAIN.test(name)) {
    const step = AXIS[properties.axis] ?? STEP.up;
    return either(held(step), held(back(step))) === false
      ? report("is held at neither end of its run") : null;
  }
  if (ROD.test(name)) {
    const behind = back(STEP[properties.facing] ?? STEP.up);
    return held(behind) === false ? report("is fixed to nothing") : null;
  }
  return Object.values(STEP).every((step) => held(step) === false)
    ? report("touches nothing") : null;
}

module.exports = { DECOR, floating };
