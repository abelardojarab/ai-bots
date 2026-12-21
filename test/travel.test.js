const test = require("node:test");
const assert = require("node:assert/strict");
const travel = require("../lib/travel");

// four stations on a square loop, 200 blocks a side, listed out of order
const station = (name, x, z) => ({ name, dispenser: [x, 74, z] });
const NORTH = station("north", 100, 0), EAST = station("east", 200, 100);
const SOUTH = station("south", 100, 200), WEST = station("west", 0, 100);
const ALL = [SOUTH, NORTH, WEST, EAST];
// walking so slow that any trip with two stations goes by train
const SLOW = { walk: { blocks: 10, secs: 100 } };
const names = (stations) => stations.map((one) => one.name);

test("a ride goes round the loop the short way, by the stations", () => {
  const toEast = travel.plan({ x: 100, z: 5 }, { x: 195, z: 100 }, ALL, SLOW);
  assert.deepEqual(names(toEast.stops), ["east"]);
  assert.equal(toEast.trackBlocks, 200);
  const toWest = travel.plan({ x: 100, z: 5 }, { x: 5, z: 100 }, ALL, SLOW);
  assert.deepEqual(names(toWest.stops), ["west"]);
  const across = travel.plan({ x: 100, z: 5 }, { x: 100, z: 195 }, ALL, SLOW);
  assert.equal(across.stops.length, 2);
  assert.equal(across.stops[1], SOUTH);
  assert.equal(across.trackBlocks, 400);
});

test("a short trip is walked, even when walking is slow", () => {
  const pair = [station("a", 0, 0), station("b", 60, 0)];
  const how = travel.plan({ x: 0, z: 5 }, { x: 60, z: 5 }, pair, SLOW);
  assert.equal(how.mode, "walk");
});

test("a long trip from station to station takes the train", () => {
  const how = travel.plan({ x: 100, z: 5 }, { x: 5, z: 100 }, ALL, {});
  assert.equal(how.mode, "train");
  assert.equal(how.board, NORTH);
  assert.equal(how.alight, WEST);
  assert.equal(how.trackBlocks, 200);
});

test("the train is skipped when both ends share a station", () => {
  const how = travel.plan({ x: 40, z: 0 }, { x: 160, z: 0 }, ALL, SLOW);
  assert.equal(how.mode, "walk");
});

test("the train is skipped when walking is faster", () => {
  const quick = { walk: { blocks: 1000, secs: 50 } };
  const how = travel.plan({ x: 100, z: 5 }, { x: 5, z: 100 }, ALL, quick);
  assert.equal(how.mode, "walk");
});

test("slow walks make the train win a trip it lost", () => {
  const from = { x: 150, z: 20 }, to = { x: 20, z: 120 };
  assert.equal(travel.plan(from, to, ALL, {}).mode, "walk");
  let history = {};
  for (let trip = 0; trip < 5; trip++) {
    history = travel.record(history, "walk", 100, 120, 40).history;
  }
  assert.equal(travel.plan(from, to, ALL, history).mode, "train");
});

test("a trip over twice its estimate wasted time", () => {
  assert.equal(travel.record({}, "walk", 100, 81, 40).wasted, true);
  assert.equal(travel.record({}, "walk", 100, 80, 40).wasted, false);
  assert.equal(travel.record({}, "train", 100, 500, 0).wasted, false);
});

test("older trips count for less than new ones", () => {
  let history = travel.record({}, "walk", 100, 10, 0).history;
  history = travel.record(history, "walk", 100, 100, 0).history;
  assert.equal(travel.speed(history, "walk"),
    (100 * 0.9 + 100) / (10 * 0.9 + 100));
});

test("with no usable trips the speed is the starting guess", () => {
  assert.equal(travel.speed({}, "train"), 7);
  assert.equal(travel.speed({ walk: { blocks: 50, secs: 0 } }, "walk"), 2.5);
  assert.equal(travel.speed({ walk: { blocks: 0, secs: 10 } }, "walk"), 2.5);
});

test("with one station or none there is no train", () => {
  const far = [{ x: 0, z: 0 }, { x: 400, z: 400 }];
  assert.equal(travel.plan(...far, [NORTH], SLOW).mode, "walk");
  assert.equal(travel.plan(...far, [], SLOW).mode, "walk");
});

test("a trip of 120 blocks may take the train, one of 119 is walked", () => {
  const pair = [station("a", 0, 0), station("b", 120, 0)];
  assert.equal(travel.plan({ x: 0, z: 0 }, { x: 119, z: 0 }, pair, SLOW)
    .mode, "walk");
  assert.equal(travel.plan({ x: 0, z: 0 }, { x: 120, z: 0 }, pair, SLOW)
    .mode, "train");
});

test("two stations are enough for a train", () => {
  const how = travel.plan({ x: 100, z: 5 }, { x: 5, z: 100 },
    [NORTH, WEST], SLOW);
  assert.equal(how.mode, "train");
});

test("a train no faster than walking is not taken", () => {
  // walking 1 block a second: 200 s; the recorded rides (boarding
  // included): 200 blocks of track in 200 s
  const even = { walk: { blocks: 1, secs: 1 },
    train: { blocks: 200, secs: 200 } };
  const from = { x: 100, z: 0 }, to = { x: 0, z: 100 };
  const how = travel.plan(from, to, [NORTH, WEST], even);
  assert.equal(how.mode, "walk");
  even.train.secs = 199;
  assert.equal(travel.plan(from, to, [NORTH, WEST], even).mode, "train");
});

test("boarding time is added only until rides are recorded", () => {
  const from = { x: 100, z: 0 }, to = { x: 0, z: 100 };
  const guess = travel.plan(from, to, [NORTH, WEST], SLOW);
  assert.equal(guess.secs, 20 + 200 / 7);
  const offStation = travel.plan({ x: 100, z: 10 }, to, [NORTH, WEST], SLOW);
  assert.equal(offStation.rideSecs, 20 + 200 / 7, "the ride alone");
  assert.ok(offStation.secs > offStation.rideSecs);
  const rides = { ...SLOW, train: { blocks: 200, secs: 40 } };
  assert.equal(travel.plan(from, to, [NORTH, WEST], rides).secs, 40);
});

test("the same station at both ends means walking, rides or not", () => {
  const rides = { train: { blocks: 200, secs: 30 } };
  const how = travel.plan({ x: 4, z: 0 }, { x: 212, z: 0 }, ALL, rides);
  assert.equal(how.mode, "walk");
});

test("unusable ride records still count the boarding time", () => {
  const from = { x: 100, z: 0 }, to = { x: 0, z: 100 };
  const empty = { ...SLOW, train: { blocks: 0, secs: 0 } };
  assert.equal(travel.plan(from, to, [NORTH, WEST], empty).secs,
    20 + 200 / 7);
});
