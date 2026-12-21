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
    ["0,2,0", "minecraft:oak_door[facing=east,half=upper]"],
    ["2,1,0", "minecraft:composter"], ["1,1,0", "minecraft:lantern"],
    ["9,3,9", "minecraft:lantern[hanging=true]"], ["9,4,9"]]);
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

test("composters in the roof go to the floor beside a wall", () => {
  const cells = compostStation();
  const report = tidyDesign(cells);
  assert.equal(report.moved, 4);
  const stations = find(cells, /composter/);
  assert.equal(stations.length, 4);
  const floorY = Math.min(...stations.map(([, y]) => y));
  for (const [, y] of stations) assert.equal(y, floorY);
  assert.equal(cells.get("1,4,1"), "minecraft:dark_oak_slab[type=bottom]");
});

test("moved stations stand against a wall", () => {
  const cells = compostStation();
  tidyDesign(cells);
  const wall = (x, y, z) =>
    /planks|slab/.test(cells.get(`${x},${y},${z}`) ?? "");
  for (const [x, y, z] of find(cells, /composter/)) {
    assert.ok([[1, 0], [-1, 0], [0, 1], [0, -1]]
      .some(([dx, dz]) => wall(x + dx, y, z + dz)), `${x},${y},${z}`);
  }
});

test("a station in mid-air or walled in moves; one on the ground stays",
  () => {
    // the lowest layer is laid into the ground: a cell left out under
    // the layer over it is ground, one higher up is air
    const floating = design([["1,0,0"], ["0,2,0", "minecraft:composter"]]);
    tidyDesign(floating);
    assert.notEqual(floating.get("0,2,0"), "minecraft:composter");
    const boxed = design([["0,0,0"], ["0,1,0", "minecraft:lectern"]]);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      boxed.set(`${dx},1,${dz}`, STONE);
      boxed.set(`${dx},2,${dz}`, STONE);
    }
    tidyDesign(boxed);
    assert.equal(boxed.get("0,1,0"), STONE);
    const grounded = design([["0,0,0"], ["2,1,0", "minecraft:composter"]]);
    tidyDesign(grounded);
    assert.equal(grounded.get("2,1,0"), "minecraft:composter");
  });

test("a station needs headroom beside it, not just an open cell", () => {
  const cells = design([["0,0,0"], ["1,0,0"],
    ["0,1,0", "minecraft:composter"], ["1,2,0"], ["-1,2,0"], ["0,2,1"],
    ["0,2,-1"]]);
  tidyDesign(cells);
  assert.notEqual(cells.get("0,1,0"), "minecraft:composter");
});

test("a station on the ground outside a sunk floor's walls stays", () => {
  const cells = compostStation();
  cells.set("3,0,-1", "minecraft:composter");
  tidyDesign(cells);
  assert.equal(cells.get("3,0,-1"), "minecraft:composter");
});

test("a station hanging over the ground outside the walls moves", () => {
  const cells = compostStation();
  cells.set("3,1,-1", "minecraft:composter");
  tidyDesign(cells);
  assert.notEqual(cells.get("3,1,-1"), "minecraft:composter");
});

test("a moved station never blocks the way in at a door", () => {
  const cells = design([["1,0,0"], ["0,0,0"], ["1,1,-1"], ["0,1,-1"],
    ["2,1,0", "minecraft:oak_door[facing=west,half=lower]"],
    ["2,2,0", "minecraft:oak_door[facing=west,half=upper]"],
    ["5,5,5", "minecraft:composter"]]);
  assert.equal(tidyDesign(cells).moved, 1);
  assert.notEqual(cells.get("1,1,0"), "minecraft:composter");
  assert.equal(cells.get("0,1,0"), "minecraft:composter");
});

test("a moved station never takes a door's own cell", () => {
  const cells = design([["0,0,0"], ["1,0,0"], ["2,0,0"],
    ["0,1,-1"], ["1,1,-1"], ["2,1,-1"], ["0,2,-1"], ["1,2,-1"], ["2,2,-1"],
    ["0,1,0", "minecraft:oak_door[facing=east,half=lower]"],
    ["0,2,0", "minecraft:oak_door[facing=east,half=upper]"],
    ["5,5,5", "minecraft:composter"]]);
  tidyDesign(cells);
  assert.equal(cells.get("0,1,0"),
    "minecraft:oak_door[facing=east,half=lower]");
  assert.equal(cells.get("2,1,0"), "minecraft:composter");
});

test("two stations do not box each other in", () => {
  // at 0,1,0 a villager can stand only at 1,1,0 (no headroom on z)
  const cells = design([["0,0,0"], ["1,0,0"], ["2,0,0"], ["-1,1,0"],
    ["0,2,-1"], ["0,2,1"], ["1,1,-1"], ["1,2,1"],
    ["5,5,5", "minecraft:composter"], ["6,5,5", "minecraft:lectern"]]);
  assert.equal(tidyDesign(cells).moved, 1);
});

// a corner at 0,1,0 whose open sides 1,1,0 and 0,1,1 have no headroom,
// so a station there could not be reached, and a good spot at 5,1,0
const POCKET = [["0,0,0"], ["-1,1,0"], ["0,1,-1"], ["1,2,0"], ["0,2,1"],
  ["1,0,0"], ["0,0,1"], ["5,0,0"], ["6,0,0"], ["5,1,-1"], ["6,1,-1"]];

test("a pocket no villager can reach is no place for a station", () => {
  const cells = design([...POCKET, ["9,9,9", "minecraft:composter"]]);
  assert.equal(tidyDesign(cells).moved, 1);
  assert.equal(cells.has("0,1,0"), false, "the pocket is left as it was");
  assert.equal(find(cells, /composter/).length, 1);
});

test("stations go to the lowest floor first", () => {
  const cells = design([["0,5,0"], ["1,5,0"], ["0,6,-1"], ["1,6,-1"],
    ["0,0,0"], ["1,0,0"], ["0,1,-1"], ["1,1,-1"],
    ["9,9,9", "minecraft:composter"]]);
  tidyDesign(cells);
  const stations = find(cells, /composter/);
  assert.equal(stations.length, 1);
  assert.equal(stations[0][1], 1);
});

test("stations side by side in a wall leave no hole", () => {
  // both hang in mid-air at y 3; only the first has a wall beside it
  for (const order of [["0,3,0", "1,3,0"], ["1,3,0", "0,3,0"]]) {
    const cells = new Map([["0,0,0", STONE], ["-1,3,0", STONE],
      ...order.map((cellKey) => [cellKey, "minecraft:composter"])]);
    tidyDesign(cells);
    assert.equal(cells.get("0,3,0"), STONE, order.join(" "));
    assert.equal(cells.get("1,3,0"), STONE, order.join(" "));
  }
});

test("stations never go up to a roof when the floor is full", () => {
  // a floor with one spot against a wall at y 1, and a roof at y 5
  const cells = design([["0,0,0"], ["1,0,0"], ["-1,1,0"], ["-1,2,0"],
    ["3,5,3"], ["4,5,3"], ["3,6,2"], ["4,6,2"],
    ["9,9,9", "minecraft:composter"], ["9,9,8", "minecraft:lectern"]]);
  assert.equal(tidyDesign(cells).moved, 1);
  const placed = find(cells, /composter|lectern/);
  assert.equal(placed.length, 1);
  assert.deepEqual(placed[0], [0, 1, 0]);
});

test("a rejected spot that was air in the design stays air", () => {
  const cells = design([...POCKET, ["0,1,0", "minecraft:air"],
    ["9,9,9", "minecraft:composter"]]);
  assert.equal(tidyDesign(cells).moved, 1);
  assert.equal(cells.get("0,1,0"), "minecraft:air");
});

test("a carpet on the floor is no place for a station", () => {
  // the only spot by a wall has a carpet; the floor under it is the
  // lowest, so nothing is placed, and the roof is never used
  const cells = design([["0,0,0"], ["1,0,0"], ["-1,1,0"], ["-1,2,0"],
    ["0,1,0", "minecraft:white_carpet"], ["3,5,3"], ["4,5,3"], ["3,6,2"],
    ["9,9,9", "minecraft:composter"]]);
  assert.equal(tidyDesign(cells).moved, 0);
  assert.equal(cells.get("0,1,0"), "minecraft:white_carpet");
});

test("a station over air the design leaves in the ground moves", () => {
  // the air at 9,-1,9 is no block: the lowest layer is still y 0
  const cells = design([["0,0,0"], ["1,0,0"], ["2,0,0"], ["-1,1,0"],
    ["3,0,0", "minecraft:air"], ["3,1,0", "minecraft:composter"],
    ["9,-1,9", "minecraft:air"], ["6,1,0", "minecraft:composter"]]);
  assert.equal(tidyDesign(cells).removed, 1);
  assert.notEqual(cells.get("3,1,0"), "minecraft:composter");
  assert.equal(cells.get("6,1,0"), "minecraft:composter", "on the ground");
});

// a hut with no floor: walls round x 0..2, z 0..1, from the layer laid
// in the ground up to y 2, under a roof at y 3 that reaches a block past
// them; roof cells come first
function hut() {
  const list = [];
  for (let x = -2; x <= 4; x++) {
    for (let z = -2; z <= 3; z++) list.push([`${x},3,${z}`]);
  }
  for (let y = 0; y < 3; y++) {
    for (const z of [0, 1]) list.push([`-1,${y},${z}`], [`3,${y},${z}`]);
    for (let x = -1; x <= 3; x++) list.push([`${x},${y},-1`], [`${x},${y},2`]);
  }
  return design(list);
}
const inHut = ([x, y, z]) => y === 1 && x >= 0 && x <= 2 && z >= 0 && z <= 1;

test("with no floor, a station goes on the ground inside, not under the"
  + " eaves", () => {
  const cells = hut();
  cells.set("1,3,0", "minecraft:composter");
  assert.equal(tidyDesign(cells).moved, 1);
  const stations = find(cells, /composter/);
  assert.equal(stations.length, 1);
  assert.ok(inHut(stations[0]), "on the ground inside the walls");
});

test("a station on the ground inside stays, and is no floor for another",
  () => {
    const cells = hut();
    cells.set("0,1,0", "minecraft:composter");
    cells.set("1,3,1", "minecraft:composter");
    assert.partialDeepStrictEqual(tidyDesign(cells),
      { sunk: 0, removed: 1, moved: 1 });
    assert.equal(cells.get("0,1,0"), "minecraft:composter");
    assert.equal(cells.get("0,2,0"), undefined);
    const stations = find(cells, /composter/);
    assert.equal(stations.length, 2);
    assert.ok(stations.every(inHut));
  });

test("a door in the walls keeps the ground inside a floor", () => {
  const cells = hut();
  cells.set("3,1,0", "minecraft:oak_door[facing=east,half=lower]");
  cells.set("3,2,0", "minecraft:oak_door[facing=east,half=upper]");
  cells.set("1,3,0", "minecraft:composter");
  assert.equal(tidyDesign(cells).moved, 1);
  const stations = find(cells, /composter/);
  assert.equal(stations.length, 1);
  assert.ok(inHut(stations[0]));
  assert.notDeepEqual(stations[0], [2, 1, 0], "not beside the door");
});

test("a station is not put in a passage one cell wide", () => {
  const list = [];
  for (let x = 0; x < 5; x++) {
    list.push([`${x},0,0`], [`${x},1,-1`], [`${x},1,1`]);
  }
  const cells = design(list);
  cells.set("9,9,9", "minecraft:water_cauldron");
  assert.partialDeepStrictEqual(tidyDesign(cells),
    { sunk: 0, removed: 1, moved: 0 });
});

test("a station is not put beside stairs", () => {
  const cells = design([["0,0,0"], ["0,0,1"], ["1,0,0"], ["1,0,1"],
    ["-1,1,0"], ["-1,1,1"], ["0,1,1", "minecraft:oak_stairs[facing=east]"],
    ["9,9,9", "minecraft:composter"]]);
  assert.equal(tidyDesign(cells).moved, 0);
});

test("a doorway left open in the walls closes the way in, and no station"
  + " goes on the roof", () => {
  const cells = hut();
  cells.delete("3,1,0");
  cells.delete("3,2,0");
  for (let x = -2; x <= 4; x++) cells.set(`${x},4,-2`, STONE);
  for (const x of [0, 1, 2]) cells.set(`${x},3,0`, "minecraft:composter");
  const { moved } = tidyDesign(cells);
  assert.ok(moved > 0);
  const stations = find(cells, /composter/);
  assert.equal(stations.length, moved);
  assert.ok(stations.every(inHut), "inside");
  assert.equal(cells.get("2,1,0"), undefined, "not beside the doorway");
});

test("with no floor at the ground, no station goes back", () => {
  // a roof on posts at y 0..2, with a parapet on its edge
  const list = [["0,0,0"], ["0,1,0"], ["0,2,0"], ["4,0,4"], ["4,1,4"],
    ["4,2,4"]];
  for (let x = 0; x <= 4; x++) {
    for (let z = 0; z <= 4; z++) list.push([`${x},3,${z}`]);
    list.push([`${x},4,0`]);
  }
  const cells = design(list);
  cells.set("2,3,2", "minecraft:composter");
  assert.partialDeepStrictEqual(tidyDesign(cells),
    { sunk: 0, removed: 1, moved: 0 });
});

test("a lantern set into the roof hangs under it instead", () => {
  const cells = compostStation();
  assert.equal(tidyDesign(cells).hung, 2);
  assert.equal(cells.get("2,4,3"), "minecraft:dark_oak_slab[type=bottom]");
  assert.equal(cells.get("2,3,3"), "minecraft:lantern[hanging=true]");
});

test("a lantern in a 3-sided ceiling with a floor over it fills it", () => {
  const cells = design([["0,0,0"], ["1,3,1", "minecraft:lantern"],
    ["0,3,1"], ["2,3,1"], ["1,3,0"], ["1,4,1"]]);
  assert.equal(tidyDesign(cells).hung, 1);
  assert.equal(cells.get("1,2,1"), "minecraft:lantern[hanging=true]");
});

test("a lantern under a beam hangs from it; one under nothing is left out",
  () => {
    const cells = design([["0,0,0"], ["5,3,5", "minecraft:lantern"],
      ["5,4,5", "minecraft:oak_log"], ["8,3,8", "minecraft:lantern"]]);
    assert.deepEqual(tidyDesign(cells),
      { sunk: 0, removed: 0, moved: 0, hung: 1, dropped: 1, railed: 0 });
    assert.equal(cells.get("5,3,5"), "minecraft:lantern[hanging=true]");
  });

test("a torch with nothing under it is left out, even under a beam", () => {
  const cells = design([["0,0,0"], ["5,3,5", "minecraft:torch"],
    ["5,4,5", "minecraft:oak_log"]]);
  assert.equal(tidyDesign(cells).dropped, 1);
  assert.equal(cells.get("5,3,5"), "minecraft:air");
});

test("a torch set into a roof gives the cell back to the roof", () => {
  const cells = design([["0,0,0"], ["1,3,1", "minecraft:torch"],
    ["0,3,1"], ["2,3,1"], ["1,3,0"], ["1,3,2"]]);
  assert.equal(tidyDesign(cells).dropped, 1);
  assert.equal(cells.get("1,3,1"), STONE);
});

test("a roof lantern over a door stays out of the door's cell", () => {
  const upper = "minecraft:oak_door[facing=east,half=upper]";
  const cells = design([["1,0,1"],
    ["1,1,1", "minecraft:oak_door[facing=east,half=lower]"],
    ["1,2,1", upper], ["1,3,1", "minecraft:lantern"],
    ["0,3,1"], ["2,3,1"], ["1,3,0"], ["1,3,2"]]);
  assert.equal(tidyDesign(cells).dropped, 1);
  assert.equal(cells.get("1,2,1"), upper);
  assert.equal(cells.get("1,3,1"), STONE);
});

test("lights side by side give the same result in either order", () => {
  // a lantern at a roof's edge and a torch beside it, both in mid-air
  const roof = [["0,0,0"], ["0,3,1"], ["1,3,0"], ["1,3,2"], ["2,3,0"],
    ["2,3,2"]];
  const lights = [["1,3,1", "minecraft:lantern"], ["2,3,1", "minecraft:torch"]];
  const results = [lights, [...lights].reverse()].map((order) => {
    const cells = design([...roof, ...order]);
    const report = tidyDesign(cells);
    return [report, cells.get("1,3,1"), cells.get("2,3,1")];
  });
  assert.deepEqual(results[0], results[1]);
  // the torch has two roof sides, and the lantern set into the roof
  // beside it makes three: no hole is left
  const [report, lanternCell, torchCell] = results[0];
  assert.deepEqual([report.hung, report.dropped], [1, 1]);
  assert.equal(lanternCell, STONE);
  assert.equal(torchCell, STONE);
});

test("a roof lantern beside a workstation takes the roof's block", () => {
  // the composter stands on a block, reachable from the one beside it
  const cells = design([["0,0,0"], ["-1,3,0"], ["0,3,1"], ["0,3,-1"],
    ["1,2,0"], ["2,2,0"], ["1,3,0", "minecraft:composter"],
    ["0,3,0", "minecraft:lantern"]]);
  tidyDesign(cells);
  assert.equal(cells.get("1,3,0"), "minecraft:composter");
  assert.equal(cells.get("0,3,0"), STONE);
});

test("a lantern on the ground the lowest layer is laid in stays", () => {
  const cells = design([["0,0,0"], ["2,1,0", "minecraft:lantern"]]);
  tidyDesign(cells);
  assert.equal(cells.get("2,1,0"), "minecraft:lantern");
});

test("stations never cut the floor of a small room in two", () => {
  // a room x 0..3, z 0..1, with its way in at 4,1,0
  const list = [];
  for (let x = -1; x <= 4; x++) {
    for (let z = -1; z <= 2; z++) {
      const inside = x >= 0 && x <= 3 && z >= 0 && z <= 1;
      list.push([`${x},0,${z}`]);
      if (!inside && !(x === 4 && z === 0)) {
        list.push([`${x},1,${z}`], [`${x},2,${z}`]);
      }
    }
  }
  // beds along the far end keep stations off it, so the first spots
  // are across the room at x 1
  for (const z of [0, 1]) list.push([`-1,1,${z}`, "minecraft:red_bed"]);
  const cells = design([...list, ["9,9,9", "minecraft:composter"],
    ["9,9,8", "minecraft:composter"], ["9,9,7", "minecraft:composter"]]);
  assert.ok(tidyDesign(cells).moved > 0);
  const free = new Set();
  for (let x = 0; x <= 3; x++) {
    for (const z of [0, 1]) {
      if (!cells.has(`${x},1,${z}`)) free.add(`${x},${z}`);
    }
  }
  const queue = ["3,0"];
  free.delete("3,0");
  while (queue.length) {
    const [x, z] = queue.pop().split(",").map(Number);
    for (const next of [`${x + 1},${z}`, `${x - 1},${z}`, `${x},${z + 1}`,
      `${x},${z - 1}`]) if (free.delete(next)) queue.push(next);
  }
  assert.equal(free.size, 0, "every free cell is reached from the door");
});

test("a station taken out is filled with a wall, not furniture", () => {
  const cells = design([["0,0,0"], ["1,0,0"], ["2,0,0"],
    ["1,1,0", "minecraft:composter"],
    ["2,1,0", "minecraft:red_bed[part=foot]"], ["0,1,0", "minecraft:chest"],
    ["1,1,1", "minecraft:oak_stairs"], ["1,1,-1"]]);
  tidyDesign(cells);
  assert.equal(cells.get("1,1,0"), STONE);
  cells.set("1,1,0", "minecraft:composter");
  cells.set("2,1,0", "minecraft:oak_fence");
  tidyDesign(cells);
  assert.equal(cells.get("1,1,0"), STONE, "a fence is no wall");
});

test("a light under a roof light is judged on the design as it was",
  () => {
    // a roof lantern over a floating torch: the lantern may hang only in
    // a cell that was empty, whichever order the two are fixed in
    const roof = [["0,0,0"], ["0,3,1"], ["2,3,1"], ["1,3,0"]];
    const lights = [["1,3,1", "minecraft:lantern"],
      ["1,2,1", "minecraft:torch"]];
    const results = [lights, [...lights].reverse()].map((order) => {
      const cells = design([...roof, ...order]);
      return [tidyDesign(cells), cells.get("1,3,1"), cells.get("1,2,1")];
    });
    assert.deepEqual(results[0], results[1]);
    assert.deepEqual(results[0].slice(1), [STONE, "minecraft:air"]);
  });

test("a lantern with two walls beside it is not in a roof", () => {
  const cells = design([["0,0,0"], ["0,3,1"], ["1,3,0"],
    ["1,3,1", "minecraft:lantern"]]);
  assert.equal(tidyDesign(cells).dropped, 1);
  assert.equal(cells.get("1,3,1"), "minecraft:air");
});

// oak stairs climbing south at x from z `from` to z `to`, each `below`
// blocks under the height of its z
const stairs = (x, below, from, to) => Array.from(
  { length: to - from + 1 }, (_, i) => [`${x},${from + i - below},${from + i}`,
    "minecraft:oak_stairs[facing=south]"]);
const RAIL_BASE = "minecraft:stone_bricks", RAIL = "minecraft:oak_fence";

test("a stair over a drop gets a fence 2 high on stone on each side",
  () => {
  const cells = design([["0,0,0"], ...stairs(0, 0, 1, 5)]);
  assert.equal(tidyDesign(cells).railed, 8);
  for (let y = 2; y <= 5; y++) {
    for (const x of [1, -1]) {
      assert.equal(cells.get(`${x},${y},${y}`), RAIL_BASE);
      assert.equal(cells.get(`${x},${y + 1},${y}`), RAIL);
      assert.equal(cells.get(`${x},${y + 2},${y}`), RAIL);
    }
  }
  assert.equal(cells.has("1,1,1"), false, "the first step has no drop");
});

test("a stair against a wall gets no rail on that side", () => {
  const cells = design([["0,0,0"], ...stairs(0, 0, 1, 5)]);
  for (let y = 0; y <= 7; y++) {
    for (let z = 0; z <= 6; z++) cells.set(`1,${y},${z}`, STONE);
  }
  assert.equal(tidyDesign(cells).railed, 4);
  assert.equal(cells.get("1,3,3"), STONE);
});

test("roof stairs, with no floor before the first, get no rail", () => {
  const cells = design([["0,0,0"], ...stairs(0, -4, 1, 5)]);
  assert.equal(tidyDesign(cells).railed, 0);
  assert.equal(cells.size, 6);
});

test("a rail never replaces a block, and fences hung without a base get "
  + "one", () => {
  const spruce = "minecraft:spruce_fence[north=true]";
  const cells = design([["0,0,0"], ...stairs(0, 0, 1, 5),
    ["-1,4,3", spruce], ["-1,5,3", spruce], ["-1,6,5", spruce],
    ["1,3,3", "minecraft:oak_sign"], ["1,5,4", "minecraft:oak_planks"],
    ["1,4,2", "minecraft:oak_planks"]]);
  assert.equal(tidyDesign(cells).railed, 5);
  assert.equal(cells.has("1,2,2"), false, "a block where the top fence goes");
  assert.equal(cells.get("1,3,3"), "minecraft:oak_sign");
  assert.equal(cells.has("1,4,3"), false);
  assert.equal(cells.has("1,4,4"), false);
  assert.equal(cells.get("1,5,4"), "minecraft:oak_planks");
  assert.deepEqual(["-1,3,3", "-1,4,3", "-1,5,3", "-1,5,5", "-1,6,5",
    "-1,7,5"].map((cellKey) => cells.get(cellKey)),
  [RAIL_BASE, spruce, spruce, RAIL_BASE, spruce, RAIL]);
});

// the cells over the steps of each flight in list, from dy 1 to dy 3
const headRoom = (list) => list.flatMap(([cellKey]) => {
  const [x, y, z] = cellKey.split(",").map(Number);
  return [1, 2, 3].map((dy) => `${x},${y + dy},${z}`);
});

test("a rail never stands where people walk on another flight", () => {
  // beside the flight at x 0: at x 1 one 3 lower, whose head room and
  // the way onto its first step are beside x 0's steps; at x -1 one 2
  // lower, whose last step leads off where x 0's side drops
  const others = [...stairs(1, 3, 4, 9), ...stairs(-1, 2, 3, 4)];
  const cells = design([["0,0,0"], ["1,0,3"], ["-1,0,2"],
    ...stairs(0, 0, 1, 9), ...others]);
  assert.ok(tidyDesign(cells).railed > 0);
  for (const cellKey of ["1,1,3", "1,2,3", "1,3,3", "-1,3,5", "-1,4,5",
    "-1,5,5",
    ...headRoom(others)]) {
    assert.equal(cells.has(cellKey), false, cellKey);
  }
  assert.equal(cells.get("-1,6,6"), RAIL_BASE, "x -1 past the other flight");
});

test("a rail may stand 4 over the floor at another flight's ends", () => {
  // at x 1 a flight 4 lower: the cell before its first step is 4 over
  // the floor; at x -1 one 3 lower ending at z 5: past it, likewise
  const cells = design([["0,0,0"], ["1,0,4"], ["-1,0,3"],
    ...stairs(0, 0, 1, 8), ...stairs(1, 4, 5, 9), ...stairs(-1, 3, 4, 5)]);
  tidyDesign(cells);
  assert.equal(cells.get("1,4,4"), RAIL_BASE);
  assert.equal(cells.get("-1,6,6"), RAIL_BASE);
});

test("at a turn the higher step's rail stands on the shared side", () => {
  // up south to a landing at 0,4,5, then up east from 1,5,5
  const east = "minecraft:oak_stairs[facing=east]";
  const cells = design([["0,0,0"], ...stairs(0, 0, 1, 4), ["0,4,5"],
    ["1,5,5", east], ["2,6,5", east], ["3,7,5", east]]);
  tidyDesign(cells);
  assert.equal(cells.get("1,5,4"), RAIL_BASE);
  assert.equal(cells.get("1,6,4"), RAIL);
  assert.equal(cells.get("2,6,6"), RAIL_BASE, "the outer side of the turn");
});
