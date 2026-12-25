const test = require("node:test");
const assert = require("node:assert/strict");
const { planRide, rideBetween, tunnelStop, railCells } =
  require("../lib/mineline");
const { TownContext, getContext, setGlobalContext } = require("../lib/context");
const { movementMethods } = require("../lib/npc/movement");
const line = require("../config/behaviors.json").mineLine;

const [CITY, COMPANY, MINE] = line.stations;
const END = tunnelStop({ x: -900, y: 16, z: 60 });
const TOWN = { x: -20, y: 69, z: 90 }, OFFICE = { x: -199, y: 65, z: 66 };
const names = (ride) => ride && [ride.board, ...ride.stops]
  .map(({ name }) => name);

test("the train is planned from the city to the company or the mine, and "
  + "back", () => {
  const room = { x: -256, y: 16, z: 64 };
  assert.deepEqual(names(planRide(line, TOWN, OFFICE)),
    [CITY.name, COMPANY.name]);
  assert.deepEqual(names(planRide(line, TOWN, room)),
    [CITY.name, COMPANY.name, MINE.name]);
  // out in the wild the city's station serves: home by train from there
  assert.deepEqual(names(planRide(line, OFFICE, { x: -260, y: 70, z: 300 })),
    [COMPANY.name, CITY.name]);
  // the ground above the mine is not the mine's
  assert.equal(planRide(line, TOWN, { x: -257, y: 65, z: 61 }), null);
  assert.deepEqual(names(planRide(line, TOWN, { x: -225, y: 65, z: 61 })),
    [CITY.name, COMPANY.name]);
  assert.deepEqual(names(planRide(line, room, TOWN)),
    [MINE.name, COMPANY.name, CITY.name]);
});

test("a station serves what is up to 40 blocks from its dispenser", () => {
  const [x, y, z] = COMPANY.dispenser;
  assert.deepEqual(names(planRide(line, TOWN, { x, y: y + 40, z })),
    [CITY.name, COMPANY.name]);
  assert.equal(planRide(line, TOWN, { x, y: y + 41, z }), null);
});

test("no train within the city, within the company, or without a line",
  () => {
    assert.equal(planRide(line, TOWN, { x: 30, y: 69, z: 20 }), null);
    assert.equal(planRide(line, OFFICE, { x: -190, y: 65, z: 70 }), null);
    assert.equal(planRide(undefined, TOWN, OFFICE), null);
  });

test("each station's button and dispenser are beside its track, and its "
  + "chest is a block of its own", () => {
  for (const { stop, button, dispenser, chest } of line.stations) {
    const [[x1, y, z], [x2]] = stop;
    assert.deepEqual(button, [(x1 + x2) / 2, y, z + 1]);
    assert.deepEqual(dispenser.slice(1), [y, z + 1]);
    assert.notDeepEqual(chest, dispenser);
  }
});

// Rides as an NPC does, with a train that gets there or not and the other
// state of carts and npc; returns what the NPC did and the carts put away.
async function ride(plan, arrives = true,
  { carts, opts, ...others } = {}) {
  const did = [];
  const train = {
    ride: async (_, board, alight) => {
      did.push(`ride ${board.name} > ${alight.name}`);
      return arrives;
    },
    clearTrack: async () => {},
    putAway: async (_, station) => did.push(`cart to ${station.name}`),
    ...carts,
  };
  setGlobalContext(new TownContext({ behaviors: { mineLine: line },
    carts: carts === null ? null : train }));
  const npc = { ...movementMethods, name: "Qwen",
    mineLineChunks: () => [],
    walkRouteInner: async ({ x, y, z }) => did.push(`walk ${x} ${y} ${z}`),
    stepTo: async ({ x, y, z }) => did.push(`step ${x} ${y} ${z}`),
    ...others };
  assert.equal(await npc.rideMineLine(plan, opts), arrives);
  return did;
}

test("an NPC goes over the wall to the platform, and back in coming home",
  async () => {
    assert.deepEqual(await ride(rideBetween(line.stations, CITY, COMPANY)),
      ["walk -68.5 74 19.5", "step -75.5 74 20.5",
        "ride city mine station > mining company station",
        "cart to mining company station", "step -186.5 65 62.5"]);
    assert.deepEqual(await ride(rideBetween(line.stations, COMPANY, CITY)),
      ["step -186.5 65 62.5",
        "ride mining company station > city mine station",
        "cart to city mine station", "step -75.5 74 20.5",
        "step -68.5 74 19.5"]);
  });

test("the walk to the train is made with the options given", async () => {
  const given = [], opts = { noPaths: true };
  await ride(rideBetween(line.stations, CITY, MINE), true, { opts,
    walkRouteInner: async (_, options) => given.push(options) });
  assert.deepEqual(given, [opts]);
});

test("the cart is taken off the track at the tunnel's end too", async () => {
  const stations = [...line.stations, END];
  assert.deepEqual((await ride(rideBetween(stations, CITY, END))).slice(2),
    ["ride city mine station > the end of the tunnel",
      "cart to the end of the tunnel"]);
  assert.deepEqual((await ride(rideBetween(stations, END, CITY)))[0],
    "ride the end of the tunnel > city mine station");
});

test("the cart of a failed ride goes back to where it came from", async () => {
  assert.deepEqual((await ride(rideBetween(line.stations, CITY, MINE),
    false)).slice(2), ["ride city mine station > mine",
    "cart to city mine station"]);
});

test("no ride without carts, while the line is taken, during the chase, "
  + "or once cancelled",
  async () => {
    const plan = rideBetween(line.stations, MINE, CITY);
    for (const carts of [{ active: {} }, { mineRider: "Mistral" }]) {
      assert.deepEqual(await ride(plan, false, { carts }), []);
    }
    assert.deepEqual(await ride(plan, false, { cancel: true }),
      ["step -258.5 16 62.5"]);
    assert.deepEqual(await ride(plan, false, { carts: null }), []);
    // another NPC took the train while this one walked to it
    const carts = { active: null };
    assert.deepEqual(await ride(plan, false, { carts,
      stepTo: async () => { getContext().carts.mineRider = "Mistral"; } }),
    []);
  });

test("the line is taken for the time of the ride, also when it fails",
  async () => {
    const during = [], plan = rideBetween(line.stations, MINE, CITY);
    const rider = () => getContext().carts.mineRider;
    await ride(plan, false, { carts: { ride: async () => {
      during.push(rider());
      return false;
    } } });
    assert.deepEqual([...during, rider()], ["Qwen", null]);
    await assert.rejects(ride(plan, false, { carts: { ride: async () => {
      throw new Error("no answer");
    } } }), /no answer/);
    assert.equal(rider(), null);
  });

test("a cancelled NPC takes no step",
  async () => {
    const tried = [];
    const step = (npc) => movementMethods.stepTo.call({ name: "Qwen",
      tryGoto: async () => { tried.push("walk"); return true; }, ...npc },
    { x: 1, y: 2, z: 3 });
    await step({});
    await step({ cancel: true });
    assert.deepEqual(tried, ["walk"]);
  });

test("the chunks kept loaded reach the end of the tunnel, 3200 blocks at "
  + "most in one box", () => {
  setGlobalContext(new TownContext({ behaviors: { mineLine: line } }));
  const chunks = (x) => movementMethods.mineLineChunks(
    tunnelStop({ x, y: 16, z: 60 }), CITY);
  assert.deepEqual(chunks(-900),
    ["-150 18 -73 18", "-150 19 -150 60", "-900 60 -151 60"]);
  assert.deepEqual(chunks(-3350).slice(2), ["-3350 60 -151 60"]);
  assert.deepEqual(chunks(-3351).slice(2),
    ["-3350 60 -151 60", "-3351 60 -3351 60"]);
  assert.deepEqual(movementMethods.mineLineChunks(CITY, COMPANY).at(-1),
    "-260 60 -151 60");
});

test("the train goes as far as the rails do", () => {
  assert.equal(railCells({ upperLength: 864 }), 864);
  assert.equal(railCells({ upperLength: 864, railGap: 700 }), 700);
  assert.equal(railCells({ upperLength: 1, railGap: 0 }), 0);
});

test("an NPC walks to the mine by train, unless it leads a player",
  async () => {
    setGlobalContext(new TownContext({ behaviors: { mineLine: line } }));
    const walk = async (opts) => {
      const did = [];
      const npc = { ...movementMethods, name: "Qwen", cancel: false,
        bot: { entity: { position: { ...TOWN, clone: () => TOWN } } },
        rideMineLine: async (_, given) => did.push(["train", given]),
        walkRouteInner: async () => { did.push(["walk"]); return "there"; } };
      assert.equal(await npc.walkRoute(OFFICE, opts), "there");
      return did;
    };
    const plain = { noPaths: true };
    assert.deepEqual(await walk(plain), [["train", plain], ["walk"]]);
    assert.deepEqual(await walk({ player: "Steve" }), [["walk"]]);
  });
