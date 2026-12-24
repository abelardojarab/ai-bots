// The pens: fences, gates and which animal belongs where.
const test = require("node:test"), assert = require("node:assert/strict");
const { center, inPens, repairs, sort, shutGates } = require("../lib/pens");

// two pens that share the fence x = 4
const PENS = [
  { types: ["sheep"], x1: 0, z1: 0, x2: 4, z2: 4, gate: [2, 0] },
  { types: ["cow", "horse"], x1: 4, z1: 0, x2: 8, z2: 4, gate: [6, 4] }];
const Y = 69;
const MAP = [
  "||+||||||",
  "|...|...|",
  "|...|...|",
  "|...|...|",
  "||||||+||"];
const NAMES = { "|": "oak_fence", "+": "oak_fence_gate" };

// Returns at() for the pens as in MAP, with changes ({ "x,z": name }).
const world = (changes = {}) => (x, y, z) =>
  changes[`${x},${z}`] ?? NAMES[MAP[z]?.[x]] ?? "air";
const todo = (changes) => repairs(PENS, Y, world(changes))
  .map(({ x, y, z, block }) => `${x} ${y} ${z} ${block}`);

test("pens as in the map need nothing", () => {
  assert.deepEqual(todo(), []);
});

test("on empty ground every fence is built, and gates to the street", () => {
  const built = (pens) => new Map(repairs(pens, Y, () => "air")
    .map(({ x, z, block }) => [`${x},${z}`, block]));
  const all = built(PENS);
  assert.equal(all.size, MAP.join("").replaceAll(".", "").length);
  assert.equal(all.get("2,0"), "minecraft:oak_fence_gate[facing=north]");
  assert.equal(all.get("6,4"), "minecraft:oak_fence_gate[facing=south]");
  const sideways = (x) => built([{ ...PENS[0], gate: [x, 2] }])
    .get(`${x},2`);
  assert.equal(sideways(0), "minecraft:oak_fence_gate[facing=west]");
  assert.equal(sideways(4), "minecraft:oak_fence_gate[facing=east]");
});

test("a pen's own ground goes up to its fence", () => {
  for (const [x, z] of [[0, 0], [8, 4], [4, 2], [6, 1]]) {
    assert.equal(inPens(PENS, x, z), true, `${x} ${z}`);
  }
  for (const [x, z] of [[-1, 2], [9, 2], [2, -1], [2, 5]]) {
    assert.equal(inPens(PENS, x, z), false, `${x} ${z}`);
  }
});

test("the middle of a pen", () => {
  assert.deepEqual(center(PENS[1]), { x: 6.5, z: 2.5 });
});

test("a gap, a walled-up gate and a wrong gate are set right", () => {
  assert.deepEqual(todo({ "0,2": "air", "2,0": "oak_fence",
    "4,2": "oak_fence_gate" }).sort(), [
    "0 69 2 minecraft:oak_fence",
    "2 69 0 minecraft:oak_fence_gate[facing=north]",
    "4 69 2 minecraft:oak_fence"]);
});

test("a second fence on any side goes, other blocks there stay", () => {
  for (const cell of ["2,-1", "-1,2", "9,2", "2,5"]) {
    assert.deepEqual(todo({ [cell]: "oak_fence" }),
      [`${cell.replace(",", " 69 ")} minecraft:air`]);
    assert.deepEqual(todo({ [cell]: "oak_log" }), []);
  }
});

test("soil in a pen goes, a step only beside the fence", () => {
  assert.deepEqual(todo({ "2,2": "red_sand" }), ["2 69 2 minecraft:air"]);
  for (const cell of ["1,2", "3,2", "2,1", "2,3"]) {
    assert.deepEqual(todo({ [cell]: "hay_block" }),
      [`${cell.replace(",", " 69 ")} minecraft:air`]);
  }
  assert.deepEqual(todo({ "2,2": "hay_block", "5,1": "oak_log" }), []);
});

test("a fence inside a pen goes, once", () => {
  assert.deepEqual(todo({ "1,1": "oak_fence", "6,2": "oak_fence_gate" }),
    ["1 69 1 minecraft:air", "6 69 2 minecraft:air"]);
});

test("a gate left open is shut, unless someone stands in it", async () => {
  const sent = [];
  const rcon = async (command) => {
    sent.push(command);
    return command.includes("2 69 0") ? "Changed the block" : "Test failed";
  };
  assert.equal(await shutGates(PENS, Y, { rcon }), 1);
  assert.equal(sent[0], "execute positioned 2 69 0 unless entity "
    + "@a[distance=..3] if block 2 69 0 minecraft:oak_fence_gate[open=true] "
    + "run setblock 2 69 0 minecraft:oak_fence_gate[facing=north]");
  assert.equal(sent.length, 2);
});

test("nothing is done to blocks that are not loaded", () => {
  assert.deepEqual(repairs(PENS, Y, () => undefined), []);
});

// Returns the tp commands sort() sends for one animal at x z.
async function sorted(x, z, { busy = false, type = "sheep" } = {}) {
  const sent = [];
  const count = await sort(PENS, { x: 4, y: Y, z: 2, radius: 9 },
    async () => busy, { rcon: async (command) => {
      if (command.includes(`type=minecraft:${type},distance=..9`)) {
        return "It has the following entity data: [I; 0, 0, 0, 1]";
      }
      if (/Pos$/.test(command)) {
        return x === null ? "No entity was found"
          : `data: [${x}d, 69.0d, ${z}d]`;
      }
      if (/^tp/.test(command)) sent.push(command);
      return "";
    } });
  assert.equal(count, sent.length);
  return sent;
}

test("an animal goes to the pen of its kind, unless it is in it", async () => {
  const home = ["tp 00000000-0000-0000-0000-000000000001 2.5 69 2.5"];
  assert.deepEqual(await sorted("1.5", "3.5"), []);
  assert.deepEqual(await sorted("6.5", "2.5"), home, "among the cows");
  assert.deepEqual(await sorted("4.45", "2.5"), home, "in the fence");
  assert.deepEqual(await sorted("0.55", "2.5"), home, "in the west fence");
  assert.deepEqual(await sorted("0.7", "4.3"), [], "leaning on it");
  assert.deepEqual(await sorted("4.38", "2.5"), home, "the east rail");
  assert.deepEqual(await sorted("2.5", "0.55"), home, "in the north fence");
  assert.deepEqual(await sorted("2.5", "4.45"), home, "in the south fence");
  assert.deepEqual(await sorted("2.5", "-8.5E-1"), home, "outside");
  assert.deepEqual(await sorted(null, ""), [], "gone since");
  assert.deepEqual(await sorted("6.5", "2.5", { busy: true }), [],
    "with a player");
  assert.deepEqual(await sorted("1.5", "2.5", { type: "horse" }),
    ["tp 00000000-0000-0000-0000-000000000001 6.5 69 2.5"], "second pen");
});
