// What the bots build, move, rename or undo is saved in the place list
// itself (PlacesManager.places), where find() looks. A stub takes
// lib/core.js's place (it needs the live secrets).
const test = require("node:test");
const assert = require("node:assert/strict");
require.cache[require.resolve("../lib/core")] = { exports: {
  log: () => {}, sleep: async () => {}, readJSON: (_, fallback) => fallback,
  writeJSON: () => {}, updateJSON: async () => {},
  rcon: async () => "Successfully cloned" } };
const { setGlobalContext } = require("../lib/context");
const { PlacesManager } = require("../lib/places");
const { CityWorks } = require("../lib/cityworks");
const { News } = require("../lib/news");
const { constructionMethods } = require("../lib/construction");
const { activitiesMethods } = require("../lib/npc/activities");

const nothing = async () => {}, registered = [];

// Returns a town whose places are the given ones, on flat grass at y 68.
function town(places = {}, areas = {}) {
  const manager = new PlacesManager({});
  manager.places = places;
  const context = { places: manager, savePlaces: () => {},
    saveState: () => {}, saveBehaviors: () => {}, saveAreas: () => {},
    state: { claims: [], houses: {} }, areas: () => areas,
    behaviors: { mainPlaces: [] }, insideCity: () => true,
    allPlaces: () => manager.all(), findPlace: (name) => manager.find(name),
    labels: { data: { labels: [{ place: "gazette lectern" }] },
      save: () => {}, rename: async () => 0 },
    team: { addWork: () => {}, blockAt: (x, y) => ({
      name: y > 68 ? "air" : "grass_block", getProperties: () => ({}) }) } };
  context.works = new CityWorks(context, "mock");
  context.works.data = { nextId: 1, projects: [] };
  Object.assign(context.works, { pathSet: () => new Set(),
    registerBuilding: async (_, { placeKey }) => registered.push(placeKey),
    refreshStreets: nothing,
    requestRemap: nothing, refreshSignposts: nothing });
  setGlobalContext(context);
  return context;
}
const site = { x: 10, y: 69, z: 20 };
const builder = { ...constructionMethods, name: "Qwen", say: nothing,
  playerPos: nothing, goTo: nothing, settle: nothing, beginJob: () => {},
  endJob: () => {}, reachBuildSpot: nothing, place: nothing,
  finishEntrance: nothing, checkStairs: nothing,
  findSiteNear: () => site, findSite: () => site,
  bot: { entity: { position: { x: 0, y: 69, z: 0 } }, players: {},
    creative: { stopFlying: () => {} }, blockAt: () => null,
    lookAt: nothing, swingArm: () => {} } };

test("a finished design or house can be found by name; a second one of the "
  + "name replaces none",
  async (context) => {
    const { places } = town();
    const plan = { name: "design", list: [], minX: 0, maxX: 4, minZ: 0,
      maxZ: 2 };
    await builder.buildBlueprint(plan, "Oak Kiosk", null, false);
    const [name, { x, y, z }] = places.find("the oak kiosk");
    assert.deepEqual([name, x, y, z], ["oak kiosk", 12, 68, 21]);
    await builder.buildBlueprint(plan, "Oak Kiosk", null, false);
    assert.deepEqual(Object.keys(places.places),
      ["oak kiosk", "oak kiosk 12 21"]);
    assert.equal(registered.at(-1), "oak kiosk 12 21");
    // the blueprints are not in git
    context.mock.method(require("node:fs"), "readFileSync", () => "");
    await builder.build("tea_house", {});
    assert.equal(places.find("tea house 10 20")[1].source, "ai");
  });

test("the Gazette's lectern can be found", async () => {
  const context = town();
  await News.prototype.placeLectern.call({ D: context, book: () => "",
    data: { lectern: { x: 5, y: 69, z: 6 } } }, {});
  assert.equal(context.places.find("gazette")[1].x, 5);
});

test("undoing a building forgets its place, also when it was renamed",
  async () => {
    const { places, works } = town({ kiosk: { x: 1 }, inn: { x: 2 } });
    works.create("Qwen", "", "", { places: ["kiosk"] });
    const inn = works.create("Qwen", "", "", { places: ["inn"] });
    works.create("Qwen", "", "").places = undefined;
    await activitiesMethods.renameThing.call({ name: "Qwen", say: nothing,
      resolveArea: () => null }, "kiosk to Tea House");
    assert.deepEqual({ ...inn.places }, { 0: "inn" });
    await works.undo({}, works.find("undo the tea house", "Qwen"));
    assert.deepEqual(places.places, { inn: { x: 2 } });
  });

// a rename that changes only the case keeps the key
test("a renamed place, building or room keeps its data, also under the "
  + "same name", async () => {
  const areas = { kiosk: { entrance: 1, areas: { bar: { x: 7 } } } };
  const { places } = town({ kiosk: { x: 1, y: 69, z: 2 } }, areas);
  const rename = (text, room = null) => activitiesMethods.renameThing.call(
    { name: "Qwen", say: nothing, resolveArea: () => room }, text);
  await rename("bar to Counter", { loc: "kiosk", areaKey: "bar" });
  await rename("counter to Counter", { loc: "kiosk", areaKey: "counter" });
  await rename("kiosk to Tea House");
  await rename("tea house to Tea house");
  assert.deepEqual(Object.keys(places.places), ["tea house"]);
  assert.equal(places.places["tea house"].x, 1);
  assert.deepEqual(areas, { "tea house": { entrance: 1, areas:
    { counter: { x: 7, formerly: "counter" } },
  aliases: ["kiosk", "tea house"] } });
});

test("a name that is taken is refused", async () => {
  const areas = { kiosk: { areas: { bar: {}, den: {} } }, hall: {} };
  const { places } = town({ kiosk: { x: 1 }, inn: { x: 2 } }, areas);
  const before = structuredClone([places.places, areas]);
  const rename = async (text, room = null) => {
    let said;
    await activitiesMethods.renameThing.call({ name: "Qwen",
      say: async (line) => { said = line; }, resolveArea: () => room }, text);
    assert.match(said, /already - give me another name/, text);
  };
  await rename("kiosk to Inn");
  await rename("kiosk to Hall");
  await rename("bar to Den", { loc: "kiosk", areaKey: "bar" });
  assert.deepEqual([places.places, areas], before);
});

// the building stands at y 60 and moves to y 69; undo() forgets its place
test("a moved building's place moves by as much, known before or not",
  async () => {
    const move = async (known) => {
      const { places, works } = town(known);
      works.create("Qwen", "building", "kiosk", { places: ["kiosk"] });
      const claim = { x1: 1, x2: 1, z1: 2, z2: 2, project: 1,
        site: { x: 1, y: 60, z: 2 } };
      await activitiesMethods.moveBuilding.call({ name: "Qwen" }, claim,
        { x: 30.5, z: 40.5 }, { key: "kiosk", title: "Kiosk" });
      return places.places.kiosk;
    };
    assert.deepEqual(await move({ kiosk: { x: 3, y: 61, z: 5, desc: "tea" } }),
      { x: 32, y: 70, z: 43, desc: "tea", source: "ai" });
    assert.deepEqual(await move({}), { x: 30, y: 69, z: 40, source: "ai",
      desc: "Kiosk (moved by Qwen)" });
  });
