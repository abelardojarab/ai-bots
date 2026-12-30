// The redstone gates in the city wall (config/behaviors.json "gates"): two
// piston doors that a button on either side opens and shuts. The copper
// bulb behind the buttons is lit while the gate is open. A gate has name,
// key (the word it is asked for by), opening (its feet cells), axis ("x" or
// "z", the way through), bulb and buttons (one on each side).
const { rcon, sleep, withLock } = require("./core");

// how long the pistons take, ms
const MOVE_MS = 1500;
// someone this near the opening keeps the gate from being shut, blocks
const KEEP_OPEN_BLOCKS = 5;

// Returns gate as a doorway, as doorBetween() and passDoor() take it
// (lib/npc/movement.js): its cell nearest to position, and the way it
// faces.
function asDoor(gate, position) {
  const away = ([x, , z]) => Math.hypot(x + 0.5 - position.x,
    z + 0.5 - position.z);
  const [x, y, z] = [...gate.opening]
    .sort((first, second) => away(first) - away(second))[0];
  return { x, y, z, facing: gate.axis === "z" ? "north" : "east" };
}

// Returns the gate's button on the side of the wall where position is; the
// first one when position is in the middle of the wall.
function buttonBeside(gate, position) {
  const along = gate.axis === "z" ? 2 : 0;
  const wall = gate.opening[0][along] + 0.5;
  const side = (value) => Math.sign(value - wall);
  return gate.buttons.find((button) =>
    side(button[along] + 0.5) === side(position[gate.axis]))
    ?? gate.buttons[0];
}

// Makes the route grid (lib/routes.js) walkable in every gate's opening:
// a survey sees the shut doors and would plan no way through. Returns
// whether that changed the grid.
function markOnGrid(grid, gates) {
  let changed = false;
  for (const [x, y, z] of (gates ?? []).flatMap((gate) => gate.opening)) {
    if (x < grid.x1 || x > grid.x2 || z < grid.z1 || z > grid.z2) continue;
    const i = (z - grid.z1) * grid.w + (x - grid.x1);
    changed ||= grid.y[i] !== y || grid.cost[i] !== 1;
    grid.y[i] = y;
    grid.cost[i] = 1;
  }
  return changed;
}

// Returns whether the gate is open.
async function isOpen(gate, io = { rcon }) {
  const reply = await io.rcon(`execute if block ${gate.bulb.join(" ")} `
    + "minecraft:waxed_copper_bulb[lit=true]");
  return /passed/i.test(String(reply));
}

// Opens the gate (open true) or shuts it, by the button on the side where
// npc stands: it walks there and presses it. When the gate has not moved
// then, the server presses the button for it. One NPC at a time works a
// gate, as a second press would undo the first. Returns whether the gate
// had to be moved.
function setGate(npc, gate, open, io = { rcon, sleep }) {
  return withLock(`gate ${gate.name}`, async () => {
    if (await isOpen(gate, io) === open) return false;
    const button = buttonBeside(gate, npc.bot.entity.position);
    const [x, y, z] = button;
    await npc.tryGoto({ x: x + 0.5, y, z: z + 0.5 }, 2, 8000)
      .catch(() => false);
    await npc.pressButton(x, y, z);
    await io.sleep(MOVE_MS);
    if (await isOpen(gate, io) === open) return true;
    const press = (powered) => io.rcon(`setblock ${x} ${y} ${z} `
      + `minecraft:stone_button[face=wall,facing=`
      + `${facing(gate, button)},powered=${powered}]`);
    await press(true);
    await io.sleep(MOVE_MS);
    await press(false);
    return true;
  });
}

// Returns the way a button on the wall faces: away from the gate's wall.
function facing(gate, button) {
  const along = gate.axis === "z" ? 2 : 0;
  const positive = button[along] > gate.opening[0][along];
  if (gate.axis === "z") return positive ? "south" : "north";
  return positive ? "east" : "west";
}

// Returns whether a player or an NPC other than name is near the opening.
async function inUse(gate, name, io = { rcon }) {
  const [x, y, z] = gate.opening[0];
  const reply = await io.rcon(`execute positioned ${x} ${y} ${z} if entity `
    + `@a[distance=..${KEEP_OPEN_BLOCKS},name=!${name}]`);
  return /passed/i.test(String(reply));
}

// Returns the gate of gates that text names by its key, or by its name
// without "gate" (for example, "far west" names a "far west gate" whose
// key is "farwest"), as a whole word; undefined when it names none. The
// longest match wins, so "far west" is not taken for the west gate.
function named(gates, text) {
  const bestMatch = (gate) => Math.max(
    ...[gate.key, gate.name.replace(/ gate$/i, "")]
      .filter((pattern) => new RegExp(`\\b${pattern}\\b`, "i").test(text))
      .map((pattern) => pattern.length));
  return gates
    .map((gate) => ({ gate, best: bestMatch(gate) }))
    .filter(({ best }) => best > 0)
    .sort((first, second) => second.best - first.best)[0]?.gate;
}

module.exports = { asDoor, buttonBeside, markOnGrid, setGate, inUse, named };
