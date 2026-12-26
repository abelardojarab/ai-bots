// Villagers.staffLibrary() and the library parts of check() against a
// stub server: lib/core.js needs the live secrets, so a stub takes its
// place in the module cache.
const test = require("node:test");
const assert = require("node:assert/strict");

const sent = [];
let lecterns = [];   // "x y z" of the lecterns on the stub server
let entity = null;   // the one villager on the stub server: its data
let crowded = false;  // no room to stand anywhere on the stub server
let noUuid = false;   // a summoned villager the stub server cannot find
let refused = false;  // the stub server sets no block
let stored = 0;       // lecterns in the storehouse
let counted = false;  // the census has read the stub's villager
const fakeCore = {
  log: () => {}, readJSON: (_, fallback) => fallback, writeJSON: () => {},
  rcon: async (command) => {
    sent.push(command);
    const block = command
      .match(/^execute if block (-?\d+) (-?\d+) (-?\d+) (\S+)/);
    if (block) {
      const [, x, y, z, what] = block;
      const lectern = lecterns.includes(`${x} ${y} ${z}`);
      if (what === "minecraft:lectern") return lectern ? "passed" : "failed";
      // each floor (y 80, 84, ...) stands on the solid block below it
      const solid = lectern || +y % 4 === 3;
      if (what === "#minecraft:air") return solid || crowded ? "" : "passed";
      return "failed";
    }
    // the villager forgets its workstation, as in the game
    if (entity && command.startsWith(`data remove entity ${entity.uuid} `
      + "Brain.memories")) entity["Brain.memories"] = "";
    const read = entity && command.match(/^data get entity (\S+) (\S+)$/);
    if (read && read[1] === entity.uuid) return entity[read[2]] ?? "";
    // the census (Villagers.allUuids) tags, reads and counts the villager
    if (/ add vc_batch$/.test(command)) {
      const found = entity && !counted;
      counted ||= !!entity;
      return found ? "Added tag 'vc_batch' to Kay" : "No entity was found";
    }
    if (/ add vc_counted$/.test(command) && entity) {
      return "Added tag 'vc_counted' to Kay";
    }
    if (/ remove vc_counted$/.test(command)) counted = false;
    if (/ remove vc_(counted|batch)$/.test(command)) {
      return "No entity was found";
    }
    if (/^execute as @e\[type=minecraft:villager,tag=vc_batch\] .* UUID$/
      .test(command)) {
      return entity ? "entity data: [I; 1, 2, 3, 4]" : "";
    }
    if (/^setblock/.test(command)) {
      return refused ? "Could not set the block" : "Changed the block";
    }
    if (/UUID$/.test(command)) {
      return noUuid ? "" : `entity data: [I; 1, 2, 3, ${sent.length}]`;
    }
    return "";
  },
};
require.cache[require.resolve("../lib/core")] = { exports: fakeCore };
const { Villagers } = require("../lib/villagers");
// no bot has the library loaded: the stub server answers for its blocks
require("../lib/context").setGlobalContext(
  { team: { blockAt: () => null } });
const storehouse = {
  withdraw: async (_id, count) => {
    const taken = Math.min(stored, count);
    stored -= taken;
    return { taken };
  },
  deposit: async (_id, count = 1) => { stored += count; },
};
const { floorsOf } = require("../lib/libraryfloors");

const library = floorsOf({ area: "t",
  box: { x1: 0, x2: 20, z1: 0, z2: 20 },
  floors: { "floor 4": { name: "Oceans", topic: "seas" },
    "floor 5": { name: "Egypt", topic: "pyramids" } } },
{ t: { areas: { "floor 4": { x: 10, y: 80, z: 10 },
  "floor 5": { x: 10, y: 84, z: 10 } } } });

// a town of villagers on a stub server with lecterns at the given spots
function town(villagers, withLecterns = []) {
  sent.length = 0;
  lecterns = withLecterns;
  entity = null;
  crowded = false;
  noUuid = false;
  refused = false;
  counted = false;
  stored = 99;
  const result = new Villagers(() => ({}), storehouse, () => library);
  for (const villager of villagers) {
    result.reg.villagers[villager.uuid] = villager;
  }
  return result;
}
const report = () => ({ librariansPlaced: 0, problems: [], wanted: [] });
const inTower = { x: 10, y: 70, z: 10 };
// the command that makes the block at x y z the workstation of uuid
const claims = (uuid, x, y, z) => `data modify entity ${uuid} `
  + "Brain.memories.\"minecraft:job_site\" set value "
  + `{value:{pos:[I;${x},${y},${z}],dimension:"minecraft:overworld"}}`;
const sentMatching = (pattern) => sent.filter((each) => pattern.test(each));

test("a jobless spare becomes the floor's librarian at its lectern",
  async () => {
    const ida = { uuid: "u1", name: "Ida", profession: "none",
      status: "ok", last: inTower };
    const villagers = town([ida], ["11 80 10"]);
    const result = report();
    await villagers.staffLibrary({ ...library, maxSummons: 0 }, result);
    assert.equal(ida.floor, "floor 4");
    assert.equal(ida.profession, "librarian");
    assert.equal(ida.house, "planetarium floor 4");
    assert.equal(ida.jobSite, null);
    assert.deepEqual(ida.last, { x: 12, y: 80, z: 10 });
    assert.equal(sentMatching(/^data merge entity u1 .*librarian/).length, 1);
    assert.ok(sent.includes(claims("u1", 11, 80, 10)));
    assert.deepEqual(sentMatching(/^tp u1 /), ["tp u1 12.5 80 10.5"]);
    assert.deepEqual(sentMatching(/^setblock/), [], "lectern was there");
    assert.equal(result.librariansPlaced, 1);
  });

test("a spare already a librarian keeps its trades", async () => {
  const lia = { uuid: "u1", name: "Lia", profession: "librarian",
    status: "ok", last: inTower };
  const villagers = town([lia], ["11 80 10"]);
  await villagers.staffLibrary({ ...library, maxSummons: 0 }, report());
  assert.equal(lia.floor, "floor 4");
  assert.deepEqual(sentMatching(/^data merge/), []);
});

test("a spare is not moved to a floor with no room for a lectern",
  async () => {
    const ida = { uuid: "u1", name: "Ida", profession: "none",
      status: "ok", last: inTower };
    const villagers = town([ida]);
    const result = report();
    const noRoom = { ...library, maxSummons: 0,
      floors: [{ ...library.floors[0], key: "floor 9", y: 90 }] };
    await villagers.staffLibrary(noRoom, result);
    assert.equal(ida.floor, undefined);
    assert.deepEqual(sentMatching(/^tp /), []);
    assert.deepEqual(result.problems,
      ["no lectern on the library's floor 9: no spot"]);
  });

test("empty floors get summoned librarians, with new names, each at its own "
  + "stored lectern",
  async () => {
    const villagers = town([]);
    const result = report();
    await villagers.staffLibrary({ ...library, maxSummons: 2 }, result);
    const summons = sentMatching(/^summon /);
    assert.equal(summons.length, 2);
    assert.match(summons[0], /CustomName:"Aldric",PersistenceRequired:1b/);
    assert.match(summons[0], /profession:"minecraft:librarian"/);
    assert.match(summons[1], /CustomName:"Bertha"/);
    assert.equal(sentMatching(/^setblock .* minecraft:lectern keep$/).length,
      2);
    assert.equal(stored, 97, "each lectern comes out of the storehouse");
    const registered = Object.values(villagers.reg.villagers);
    assert.equal(registered.length, 2);
    const [aldric, bertha] = registered;
    const placed = sentMatching(/^setblock /)
      .map((command) => command.split(" ").slice(1, 4));
    assert.equal(placed.length, 2);
    assert.deepEqual(sentMatching(/^data modify /),
      [claims(aldric.uuid, ...placed[0]), claims(bertha.uuid, ...placed[1])],
      "each works at its own lectern");
    assert.equal(aldric.name, "Aldric");
    assert.equal(aldric.floor, "floor 4");
    assert.equal(aldric.house, "planetarium floor 4");
    assert.equal(bertha.floor, "floor 5");
    assert.equal(result.librariansPlaced, 2);
  });

test("a floor waits, unstaffed, while the storehouse has no lectern",
  async () => {
    const villagers = town([]);
    stored = 0;
    const result = report();
    await villagers.staffLibrary({ ...library, maxSummons: 1 }, result);
    assert.deepEqual(sentMatching(/^(summon|setblock) /), []);
    assert.deepEqual(result.wanted, ["lectern"]);
    assert.deepEqual(result.problems, []);
  });

test("a lectern the server refuses goes back, with a problem and no summons",
  async () => {
    const villagers = town([]);
    refused = true;
    const result = report();
    await villagers.staffLibrary({ ...library, maxSummons: 1 }, result);
    assert.equal(sentMatching(/^setblock /).length, 1);
    assert.equal(stored, 99);
    assert.deepEqual(sentMatching(/^summon /), []);
    assert.equal(result.problems.length, 1);
    assert.match(result.problems[0], /^no lectern on the library's floor 4: /);
  });

test("a spare takes the floor that has a lectern, not the lower one "
  + "without, and nobody is summoned to it", async () => {
  const ida = { uuid: "u1", name: "Ida", profession: "none",
    status: "ok", last: inTower };
  const villagers = town([ida], ["11 84 10"]);
  stored = 0;
  const result = report();
  await villagers.staffLibrary({ ...library, maxSummons: 1 }, result);
  assert.equal(ida.floor, "floor 5");
  assert.deepEqual(sentMatching(/^summon /), []);
  assert.deepEqual(result.wanted, ["lectern"]);
});

test("past the name list a librarian is named for its floor; a floor "
  + "whose name is taken too gets a problem, no lectern "
  + "and only a spare", async () => {
    const floors = Array.from({ length: 60 }, (_, index) =>
      ({ key: `floor ${index}`, name: `F${index}`, topic: "t",
        x: 10, y: 80 + 4 * index, z: 10 }));
    const villagers = town([{ uuid: "u9", name: "F55 Librarian",
      status: "ok" }]);
    const result = report();
    await villagers.staffLibrary({ ...library, floors, maxSummons: 60 },
      result);
    const names = sentMatching(/^summon /)
      .map((command) => command.match(/CustomName:"([^"]+)"/)?.[1]);
    assert.equal(names.length, 59);
    assert.equal(stored, 99 - 59, "the skipped floor takes no lectern");
    assert.deepEqual(names.slice(50, 53),
      ["Imogen", "F51 Librarian", "F52 Librarian"]);
    assert.ok(!names.includes("F55 Librarian"));
    assert.deepEqual(result.problems, ["no name left for the F55 librarian"]);

    // a spare has its own name
    const ida = villagers.reg.villagers.u1 = { uuid: "u1", name: "Ida",
      profession: "none", status: "ok", last: inTower };
    await villagers.staffLibrary({ ...library, floors, maxSummons: 0 },
      report());
    assert.equal(ida.floor, "floor 55");
  });

test("a released keeper that cannot move to an empty floor lets its "
  + "old floor go", async () => {
  const keeper = { uuid: "u1", name: "Kay", profession: "librarian",
    status: "ok", floor: "floor 4", assignedHouse: "planetarium floor 4" };
  const twin = { ...keeper, uuid: "u2", name: "Twin", last: inTower };
  const villagers = town([keeper, twin]);
  const noRoom = { ...library, maxSummons: 0, floors: [library.floors[0],
    { ...library.floors[1], key: "floor 9", y: 90 }] };
  await villagers.staffLibrary(noRoom, report());
  assert.equal(keeper.floor, "floor 4");
  assert.equal(twin.floor, undefined);
  assert.equal(twin.assignedHouse, undefined);
});

test("a floor with no room for a lectern is reported, not summoned for",
  async () => {
    const villagers = town([]);
    const result = report();
    const noRoom = { ...library, maxSummons: 1,
      floors: [{ ...library.floors[0], key: "floor 9", y: 90 }] };
    await villagers.staffLibrary(noRoom, result);
    assert.deepEqual(sentMatching(/^summon /), []);
    assert.deepEqual(result.problems,
      ["no lectern on the library's floor 9: no spot"]);
  });

test("a released keeper leaves its floor's house, and only that house",
  async () => {
    const keeper = { uuid: "u1", name: "Kay", profession: "librarian",
      status: "ok", floor: "floor 4", assignedHouse: "planetarium floor 4" };
    const twin = { ...keeper, uuid: "u2", name: "Twin" };
    const own = { ...keeper, uuid: "u3", name: "Own",
      assignedHouse: "own house" };
    const villagers = town([keeper, twin, own], ["11 80 10", "11 84 10"]);
    await villagers.staffLibrary({ ...library, maxSummons: 0 }, report());
    assert.equal(keeper.floor, "floor 4");
    assert.equal(twin.floor, undefined);
    assert.equal(twin.assignedHouse, undefined);
    assert.equal(own.floor, undefined);
    assert.equal(own.assignedHouse, "own house");
  });

// the stub's one villager, a floor 4 keeper standing at y and working
// at the lectern at job
const ONE = "00000001-0000-0002-0000-000300000004";
function keeperAt(y, job, withLecterns) {
  const villagers = town([{ uuid: ONE, name: "Kay",
    profession: "librarian", status: "ok", floor: "floor 4",
    assignedHouse: "planetarium floor 4" }], withLecterns);
  entity = { uuid: ONE,
    Pos: `entity data: [10.5d, ${y}.0d, 10.5d]`,
    VillagerData: "entity data: {level: 2, profession: "
      + "\"minecraft:librarian\", type: \"minecraft:plains\"}",
    CustomName: "entity data: \"Kay\"", Age: "entity data: 0",
    "Brain.memories": "entity data: {\"minecraft:job_site\": {value: "
      + `{pos: [I; ${job.x}, ${job.y}, ${job.z}], `
      + "dimension: \"minecraft:overworld\"}}}",
  };
  return villagers;
}
const onFloor4 = { x: 11, y: 80, z: 10 };

test("by day a keeper on another floor is taken beside its lectern "
  + "and keeps its house", async () => {
  const villagers = keeperAt(85, onFloor4, ["11 80 10"]);
  const result = await villagers.check("test", "day");
  const kay = villagers.reg.villagers[ONE];
  assert.equal(kay.status, "brought back to its floor");
  assert.equal(result.broughtBack, 1);
  assert.deepEqual(sentMatching(/^tp /), [`tp ${ONE} 12.5 80 10.5`]);
  assert.equal(kay.house, "planetarium floor 4");
});

test("by day a keeper with no room beside its lectern goes on top of it",
  async () => {
    const villagers = keeperAt(85, onFloor4, ["11 80 10"]);
    crowded = true;
    await villagers.check("test", "day");
    assert.deepEqual(sentMatching(/^tp /), [`tp ${ONE} 11.5 81 10.5`]);
  });

test("at night a keeper on another floor is left there", async () => {
  const villagers = keeperAt(85, onFloor4, ["11 80 10"]);
  await villagers.check("test", "night");
  assert.notEqual(villagers.reg.villagers[ONE].status,
    "brought back to its floor");
  assert.deepEqual(sentMatching(/^tp /), []);
});

test("a check staffs the library's empty floors and leaves a keeper on "
  + "its floor where it is", async () => {
  const villagers = keeperAt(81, onFloor4, ["11 80 10"]);
  const result = await villagers.check("test", "day");
  assert.equal(sentMatching(/^summon .*CustomName:"Aldric"/).length, 1);
  assert.equal(result.librariansPlaced, 1);
  // Kay is on its floor: not moved
  assert.deepEqual(sentMatching(new RegExp(`^tp ${ONE} `)), []);
  assert.notEqual(villagers.reg.villagers[ONE].status,
    "brought back to its floor");
});

test("a summon the server cannot find registers nobody and keeps the "
  + "name for the next floor", async () => {
  const villagers = town([], ["11 80 10", "11 84 10"]);
  noUuid = true;
  const result = report();
  await villagers.staffLibrary(library, result);
  assert.equal(sentMatching(/^summon .*CustomName:"Aldric"/).length, 2);
  assert.deepEqual(villagers.list(), []);
  assert.equal(result.librariansPlaced, 0);
});

test("with no library a day check moves and summons nobody", async () => {
  assert.equal(new Villagers(() => ({})).libraryFn(), null);
  const villagers = keeperAt(85, onFloor4, ["11 80 10"]);
  villagers.libraryFn = () => null;
  const result = await villagers.check("test", "day");
  assert.deepEqual(sentMatching(/^(tp|summon) /), []);
  assert.equal(result.librariansPlaced, 0);
});

test("a keeper working off its floor gets its floor's lectern instead",
  async () => {
    const villagers = keeperAt(81, { x: 11, y: 70, z: 10 }, ["11 80 10"]);
    villagers.reg.villagers[ONE].jobSite = { x: 11, y: 70, z: 10 };
    await villagers.check("test", "night");
    assert.ok(sent.includes(`data remove entity ${ONE} `
      + "Brain.memories.\"minecraft:job_site\""));
    assert.deepEqual(sentMatching(new RegExp(`^data modify entity ${ONE}`)),
      [claims(ONE, 11, 80, 10)]);
    assert.equal(villagers.reg.villagers[ONE].jobSite, null);
    assert.equal(sentMatching(new RegExp(`^tp ${ONE} `)).length, 1);
  });

test("a keeper brought back keeps its floor", async () => {
  const villagers = town([{ uuid: "old", name: "Kay",
    profession: "librarian", status: "ok", floor: "floor 4",
    jobSite: onFloor4 }]);
  await villagers.respawn("Kay");
  const back = Object.values(villagers.reg.villagers)
    .find((villager) => villager.uuid !== "old");
  assert.equal(back.floor, "floor 4");
});

test("a keeper with no workstation memory is not told to forget one; "
  + "with no library it is reported as having no home", async () => {
  const villagers = keeperAt(81, onFloor4, ["11 80 10"]);
  entity["Brain.memories"] = "";
  await villagers.check("test", "night");
  assert.deepEqual(sentMatching(/^data remove .*job_site/), []);
  const alone = keeperAt(81, onFloor4, ["11 80 10"]);
  entity["Brain.memories"] = "";
  alone.libraryFn = () => null;
  const result = await alone.check("test", "night");
  assert.ok(result.problems.some((each) => each.startsWith("Kay (librarian) "
    + "has no workstation and no home")), result.problems.join("; "));
});

test("a summoned librarian takes the first name no villager has",
  async () => {
    const villagers = town([{ uuid: "a1", name: "Aldric",
      profession: "farmer", status: "ok", last: { x: 90, y: 70, z: 90 } }],
    ["11 80 10", "11 84 10"]);
    await villagers.staffLibrary({ ...library, maxSummons: 1 }, report());
    assert.deepEqual(sentMatching(/^summon /).map((command) =>
      command.match(/CustomName:"(\w+)"/)[1]), ["Bertha"]);
  });

test("a villager that keeps no floor lives at the place nearest it",
  async () => {
    const villagers = keeperAt(81, onFloor4, ["11 80 10"]);
    const kay = villagers.reg.villagers[ONE];
    delete kay.floor;
    delete kay.assignedHouse;
    villagers.placesFn = () => ({ bakery: { x: 12, z: 10 } });
    villagers.libraryFn = () => null;   // or it takes floor 4 again
    await villagers.check("test", "night");
    assert.equal(kay.house, "bakery");
  });
