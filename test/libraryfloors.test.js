const test = require("node:test");
const assert = require("node:assert/strict");
const libraryFloors = require("../lib/libraryfloors");
const behaviors = require("../config/behaviors.json");
const areas = require("../config/areas.json");

const config = {
  area: "tower", box: { x1: 0, x2: 10, z1: 0, z2: 10 }, maxSummons: 1,
  floors: { top: { name: "Top", topic: "stars" },
    low: { name: "Low", topic: "seas", city: "the port" },
    lost: { name: "Lost" } },
};
const spots = { areas: { low: { x: 5, y: 80, z: 5 },
  top: { x: 5, y: 84, z: 5 } } };
const library = libraryFloors.floorsOf(config, { tower: spots });
const at = (y, x = 5) => ({ x, y, z: 5 });
const villager = (name, more) => ({ name, profession: "librarian",
  last: at(70), ...more });
const keys = (floors) => floors.map((floor) => floor.key);
const names = (villagers) => villagers.map((each) => each.name);

test("floors come sorted by y, without the ones areas.json lacks; "
  + "maxSummons is kept, 2 by default", () => {
  assert.deepEqual(keys(library.floors), ["low", "top"]);
  assert.deepEqual(library.floors[0],
    { key: "low", name: "Low", topic: "seas", city: "the port",
      x: 5, y: 80, z: 5 });
  assert.equal(library.maxSummons, 1);
  assert.equal(libraryFloors.floorsOf({ ...config, maxSummons: undefined },
    { tower: spots }).maxSummons, 2);
  assert.equal(libraryFloors.floorsOf({ ...config, maxSummons: 0 },
    { tower: spots }).maxSummons, 0);
});

test("no config, floors, box, area or placed floor means no library",
  () => {
    const of = (changed, where = { tower: spots }) =>
      libraryFloors.floorsOf(changed, where);
    assert.equal(of(undefined), null);
    assert.equal(of({ ...config, floors: undefined }), null);
    assert.equal(of({ ...config, box: undefined }), null);
    assert.equal(of(config, {}), null);
    assert.equal(of(config, null), null);
    assert.equal(of(config, { tower: { areas: { other: at(80) } } }), null);
  });

test("a box whose x or z bounds are missing, not numbers or reversed "
  + "means no library", () => {
    for (const box of [{ x1: 0, x2: 10, z1: 0 }, { x1: 0, X2: 10, z1: 0,
      z2: 10 }, { x1: 10, x2: 0, z1: 0, z2: 10 },
    { x1: 0, x2: 10, z1: 10, z2: 0 }, { x1: "0", x2: 10, z1: 0, z2: 10 },
    { x1: 0, x2: "10", z1: 0, z2: 10 }, { x1: 0, x2: Infinity, z1: 0,
      z2: 10 }]) {
      assert.equal(libraryFloors.floorsOf({ ...config, box },
        { tower: spots }), null, JSON.stringify(box));
    }
    assert.ok(libraryFloors.floorsOf({ ...config,
      box: { x1: 3, x2: 3, z1: 4, z2: 4 } }, { tower: spots }));
  });

test("a maxSummons below 0 or not whole means no library", () => {
  for (const maxSummons of [-1, 1.5, "2"]) {
    assert.equal(libraryFloors.floorsOf({ ...config, maxSummons },
      { tower: spots }), null, String(maxSummons));
  }
});

test("the box's edge blocks are in the tower, past them is not", () => {
  const floorAt = (x, z) => libraryFloors.floorAt(library,
    { x, y: 80, z });
  for (const [x, z] of [[0, 0], [10.9, 10.9]]) {
    assert.equal(floorAt(x, z), "low", `${x} ${z}`);
  }
  for (const [x, z] of [[-0.1, 5], [11, 5], [5, -0.1], [5, 11]]) {
    assert.equal(floorAt(x, z), null, `${x} ${z}`);
  }
});

test("a floor runs from its y to the next floor's", () => {
  const floorAt = (y) => libraryFloors.floorAt(library, at(y));
  assert.equal(floorAt(79), null);
  assert.equal(floorAt(80), "low");
  assert.equal(floorAt(83), "low");
  assert.equal(floorAt(84), "top");
  assert.equal(floorAt(150), "top");
});

test("the tower's box includes its edges and nothing past them", () => {
  const floorAt = (x, z) => libraryFloors.floorAt(library, { x, y: 84, z });
  for (const [x, z] of [[0, 5], [10, 5], [5, 0], [5, 10]]) {
    assert.equal(floorAt(x, z), "top", `${x} ${z}`);
  }
  for (const [x, z] of [[-1, 5], [11, 5], [5, -1], [5, 11]]) {
    assert.equal(floorAt(x, z), null, `${x} ${z}`);
  }
  assert.equal(libraryFloors.floorAt(library, null), null);
});

test("the top floor's house is the planetarium", () => {
  assert.equal(libraryFloors.houseOf("floor 4"), "planetarium floor 4");
  assert.equal(libraryFloors.houseOf("planetarium"), "planetarium");
});

test("spares in the tower fill empty floors, librarians first", () => {
  const idle = villager("Ida", { profession: "none" });
  const plan = libraryFloors.staffPlan(library, [idle, villager("Lia")]);
  assert.deepEqual(
    plan.assign.map((each) => [each.villager.name, each.floor.key]),
    [["Lia", "low"], ["Ida", "top"]]);
  assert.deepEqual(plan.summon, []);
});

test("other workers, children and villagers outside stay put", () => {
  const plan = libraryFloors.staffPlan(library, [
    villager("Smith", { profession: "armorer" }),
    villager("Kid", { isBaby: true }),
    villager("Away", { last: at(70, 20) }), villager("Lost", { last: null })]);
  assert.deepEqual(plan.assign, []);
});

test("floors no spare fills are summoned for, up to maxSummons", () => {
  const plan = libraryFloors.staffPlan(library, []);
  assert.deepEqual(keys(plan.summon), ["low"]);
  const all = libraryFloors.staffPlan({ ...library, maxSummons: 5 }, []);
  assert.deepEqual(keys(all.summon), ["low", "top"]);
  const none = libraryFloors.staffPlan({ ...library, maxSummons: 0 }, []);
  assert.deepEqual(none.summon, []);
});

test("a second keeper or a lost floor's outside the tower is released",
  () => {
    const away = at(70, 20);
    const keeper = villager("Kay", { floor: "low" });
    const twin = villager("Twin", { floor: "low", last: away });
    const old = villager("Old", { floor: "lost", last: away });
    const plan = libraryFloors.staffPlan(library, [keeper, twin, old]);
    assert.deepEqual(names(plan.release), ["Twin", "Old"]);
    assert.deepEqual(plan.assign, []);
    assert.deepEqual(keys(plan.summon), ["top"]);
  });

test("a released keeper in the tower takes an empty floor first", () => {
  const keeper = villager("Kay", { floor: "low" });
  const twin = villager("Twin", { floor: "low" });
  const old = villager("Old", { floor: "lost" });
  const plan = libraryFloors.staffPlan(library, [keeper, twin, old]);
  assert.deepEqual(
    plan.assign.map((each) => [each.villager.name, each.floor.key]),
    [["Twin", "top"]]);
  assert.deepEqual(names(plan.release), ["Old"]);
  assert.deepEqual(plan.summon, []);
});

test("only a floor's keeper off its floor is off its floor", () => {
  const keeper = villager("Kay", { floor: "low" });
  const offFloor = (who, position) =>
    libraryFloors.offFloor(library, who, position);
  assert.equal(offFloor(keeper, at(81)), false);
  assert.equal(offFloor(keeper, at(85)), true);
  assert.equal(offFloor(keeper, at(81, 30)), true);
  assert.equal(offFloor(villager("Free"), at(85)), false);
  // a floor taken out of the config: staffPlan releases its keeper
  assert.equal(offFloor(villager("Gone", { floor: "lost" }), at(85)),
    false);
});

test("behaviors.json names library floors areas.json places, each once, "
  + "each with a topic", () => {
  const real = libraryFloors.floorsOf(behaviors.libraryFloors, areas);
  const configured = Object.keys(behaviors.libraryFloors.floors);
  assert.ok(configured.length > 0);
  assert.deepEqual(keys(real.floors), configured);
  assert.equal(new Set(real.floors.map((floor) => floor.name)).size,
    configured.length);
  for (const floor of real.floors) assert.ok(floor.topic, floor.key);
});
