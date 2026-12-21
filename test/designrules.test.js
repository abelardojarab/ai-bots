const test = require("node:test");
const assert = require("node:assert/strict");
const { tidyDesign } = require("../lib/designrules");
const { groundDesign } = require("../lib/floorplan");

// The compost station as built: 8 x 8, walls y 0-3, the floor at the
// door's threshold (y 0), composters and lanterns set into the roof.
function compostStation() {
  const cells = new Map();
  const put = (x, y, z, block) => cells.set(`${x},${y},${z}`, block);
  for (let x = 0; x < 8; x++) {
    for (let z = 0; z < 8; z++) {
      const wall = x === 0 || x === 7 || z === 0 || z === 7;
      for (let y = 0; y < 4; y++) {
        if (wall) put(x, y, z, "minecraft:dark_oak_planks");
      }
      if (!wall) put(x, 0, z, "minecraft:oak_planks");
      put(x, 4, z, "minecraft:dark_oak_slab[type=bottom]");
    }
  }
  put(3, 0, 7, "minecraft:spruce_door[facing=north,half=lower]");
  put(3, 1, 7, "minecraft:spruce_door[facing=north,half=upper]");
  for (const [x, z] of [[1, 1], [2, 1], [5, 1], [6, 1], [3, 3], [4, 3]]) {
    put(x, 4, z, "minecraft:composter");
  }
  put(2, 4, 3, "minecraft:lantern");
  put(5, 4, 4, "minecraft:lantern");
  return cells;
}
const find = (cells, pattern) => [...cells]
  .filter(([, block]) => pattern.test(block))
  .map(([cellKey]) => cellKey.split(",").map(Number));
const STONE = "minecraft:stone";
const design = (list) =>
  new Map(list.map(([cellKey, block]) => [cellKey, block ?? STONE]));

test("a floor at the door's threshold is sunk, and the walls kept", () => {
  const cells = compostStation();
  const report = tidyDesign(cells);
  assert.equal(report.sunk, 36);
  const ground = groundDesign(cells);
  assert.equal(ground.dropped, 0, "nothing left hanging");
  const doors = find(cells, /_door\[.*half=lower/);
  assert.equal(doors.length, 1);
  const [[, doorY]] = doors;
  assert.equal(cells.get(`3,${doorY - 1},3`), "minecraft:oak_planks");
  assert.equal(cells.get(`3,${doorY - 1},7`), "minecraft:oak_planks",
    "the door stands on the floor block");
  assert.equal(cells.get(`3,${doorY},6`) ?? "minecraft:air", "minecraft:air");
  assert.equal(cells.get(`0,${doorY - 1},0`), "minecraft:dark_oak_planks");
});

test("a floor over a design block is not its bottom: no footing", () => {
  const cells = compostStation();
  cells.set("0,-1,0", "minecraft:cobblestone");
  assert.equal(tidyDesign(cells).sunk, 36);
  assert.equal(cells.has("0,-1,1"), false);
});

test("the footing skips empty cells, upper blocks and sunk floors", () => {
  const cells = compostStation();
  cells.set("9,0,9", "minecraft:air");
  cells.set("9,3,3", "minecraft:dark_oak_stairs");
  cells.set("9,1,5", "minecraft:oak_door[facing=east,half=lower]");
  cells.set("10,1,5", "minecraft:oak_planks");
  tidyDesign(cells);
  assert.equal(cells.has("9,-1,9"), false);
  assert.equal(cells.has("9,2,3"), false);
  assert.equal(cells.get("10,0,5"), "minecraft:oak_planks");
  assert.equal(cells.has("10,-1,5"), false);
});

test("an upstairs floor at a door sinks, with no footing", () => {
  const cells = design([["0,0,0"],
    ["0,3,0", "minecraft:oak_door[facing=east,half=lower]"],
    ["0,4,0", "minecraft:oak_door[facing=east,half=upper]"],
    ["1,3,0", "minecraft:oak_planks"]]);
  assert.equal(tidyDesign(cells).sunk, 1);
  assert.equal(cells.get("1,2,0"), "minecraft:oak_planks");
  assert.equal(cells.has("0,-1,0"), false);
});

test("a step at a door that stands on something is not a raised floor", () => {
  const cells = design([["0,0,0"],
    ["0,3,0", "minecraft:oak_door[facing=east,half=lower]"],
    ["1,2,0"], ["1,3,0", "minecraft:oak_stairs"]]);
  assert.equal(tidyDesign(cells).sunk, 0);
});

test("a floor that stands on something is not raised", () => {
  const cells = compostStation();
  for (let x = 1; x < 7; x++) {
    for (let z = 1; z < 7; z++) cells.set(`${x},-1,${z}`, STONE);
  }
  assert.equal(tidyDesign(cells).sunk, 0);
});

test("nothing sunk: no cells, all air, an upper door half", () => {
  for (const cells of [new Map(), design([["0,0,0", "minecraft:air"]]),
    design([["0,0,0"], ["1,2,0", "minecraft:oak_planks"],
      ["0,2,0", "minecraft:oak_door[facing=east,half=upper]"]])]) {
    assert.equal(tidyDesign(cells).sunk, 0);
  }
});

test("a usable room is left as it is", () => {
  const cells = design([["0,0,0"], ["1,0,0"], ["2,0,0"],
    ["0,1,0", "minecraft:oak_door[facing=east,half=lower]"],
    ["0,2,0", "minecraft:oak_door[facing=east,half=upper]"]]);
  const before = new Map(cells);
  const report = tidyDesign(cells);
  assert.ok(Object.values(report).every((count) => count === 0),
    JSON.stringify(report));
  assert.deepEqual(cells, before);
});

test("a floor with a block under or over it is not sunk", () => {
  const door = ["0,3,0", "minecraft:oak_door[facing=east,half=lower]"];
  const over = design([["0,0,0"], door, ["1,3,0", "minecraft:oak_planks"],
    ["1,4,0", "minecraft:white_carpet"]]);
  assert.equal(tidyDesign(over).sunk, 0);
  const under = design([["0,0,0"], door, ["1,3,0", "minecraft:oak_planks"],
    ["1,2,0", "minecraft:white_carpet"]]);
  assert.equal(tidyDesign(under).sunk, 0);
  assert.equal(under.get("1,2,0"), "minecraft:white_carpet");
});

test("doors one level apart sink a floor once, in any order", () => {
  const lower = ["0,2,0", "minecraft:oak_door[facing=east,half=lower]"];
  const upper = ["0,3,1", "minecraft:oak_door[facing=east,half=lower]"];
  const results = [[lower, upper], [upper, lower]].map((doors) => {
    const cells = design([["0,0,0"], ...doors, ["1,3,0"], ["1,3,1"]]);
    return [tidyDesign(cells).sunk, [...cells].sort().join(" ")];
  });
  assert.deepEqual(results[0], results[1]);
  const [sunk, layout] = results[0];
  assert.equal(sunk, 2, "the upper door's floor sinks one block");
  assert.match(layout, /1,2,0,minecraft:stone 1,2,1,minecraft:stone/);
  assert.doesNotMatch(layout, /1,1,0|1,1,1/, "and not a second time");
});

test("the footing fills an air cell under the ground layer", () => {
  const cells = compostStation();
  cells.set("0,-1,0", "minecraft:air");
  tidyDesign(cells);
  assert.equal(cells.get("0,-1,0"), "minecraft:dark_oak_planks");
});

test("a carpet at a door's threshold is no raised floor", () => {
  const cells = design([["0,0,0"],
    ["0,1,0", "minecraft:oak_door[facing=east,half=lower]"],
    ["0,2,0", "minecraft:oak_door[facing=east,half=upper]"],
    ["1,1,0", "minecraft:white_carpet"], ["2,1,0", "minecraft:oak_planks"]]);
  assert.equal(tidyDesign(cells).sunk, 0);
  assert.equal(cells.get("1,1,0"), "minecraft:white_carpet");
});

test("a block on the jamb side (z) of a door facing east is no floor", () => {
  const cells = design([["0,0,0"], ["1,0,0"],
    ["0,1,0", "minecraft:oak_door[facing=east,half=lower]"],
    ["0,2,0", "minecraft:oak_door[facing=east,half=upper]"],
    ["0,1,1", "minecraft:oak_planks"]]);
  assert.equal(tidyDesign(cells).sunk, 0);
  assert.equal(cells.get("0,1,1"), "minecraft:oak_planks");
});

test("a door opens onto both sides along its facing", () => {
  for (const [facing, floor] of [["north", "0,1,1"], ["east", "-1,1,0"]]) {
    const cells = design([["0,0,0"], [floor, "minecraft:oak_planks"],
      ["0,1,0", `minecraft:oak_door[facing=${facing},half=lower]`]]);
    assert.equal(tidyDesign(cells).sunk, 1, facing);
  }
});

test("a door with no facing may open onto any side", () => {
  const cells = design([["0,0,0"],
    ["0,1,0", "minecraft:oak_door[half=lower]"],
    ["0,2,0", "minecraft:oak_door[half=upper]"],
    ["0,1,1", "minecraft:oak_planks"]]);
  assert.equal(tidyDesign(cells).sunk, 1);
  assert.equal(cells.get("0,0,1"), "minecraft:oak_planks");
});

test("a design starting above y 0 gets a footing under its bottom", () => {
  const cells = new Map([...compostStation()].map(([cellKey, block]) => {
    const [x, y, z] = cellKey.split(",").map(Number);
    return [`${x},${y + 2},${z}`, block];
  }));
  assert.equal(tidyDesign(cells).sunk, 36);
  assert.equal(cells.get("1,1,1"), "minecraft:oak_planks");
  assert.equal(cells.get("0,1,0"), "minecraft:dark_oak_planks");
});
