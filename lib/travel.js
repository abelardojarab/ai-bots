// How a bot gets somewhere: on foot, or on the wall railway when that
// is faster. Walking and riding speeds start from rough guesses and are
// learned from the bots' own timed trips (travel.json), so a walk that
// keeps taking too long makes the train win next time.

// starting guesses (blocks a second, counted by distance()) and the
// time it takes to get a cart out and board it, until rides are
// recorded (a recorded ride's time includes its boarding)
const DEFAULT_SPEED = { walk: 2.5, train: 7 };
const BOARDING_SECONDS = 20;
// trips shorter than this are always walked
const MIN_TRAIN_TRIP = 120;
// a trip that took over this many times its estimate wasted time
const WASTED_FACTOR = 2;
// how much an older trip counts each time a new one is recorded
const KEEP = 0.9;

// Returns the blocks between two spots along x plus along z, as the
// roads and the wall railway run.
const distance = (from, to) =>
  Math.abs(from.x - to.x) + Math.abs(from.z - to.z);
// Returns where a station is, for planning: its dispenser, beside the
// track at its middle.
const stopOf = (station) => {
  const [x, y, z] = station.dispenser;
  return { x, y, z };
};

// Returns whether history has usable trips for mode: some distance in
// some time.
const learned = (history, mode) =>
  history?.[mode]?.blocks > 0 && history[mode].secs > 0;

// Returns the learned speed for a mode ("walk" or "train"): blocks a
// second over the recorded trips, or the starting guess when there are
// none (or they cover no distance or no time).
function speed(history, mode) {
  return learned(history, mode)
    ? history[mode].blocks / history[mode].secs : DEFAULT_SPEED[mode];
}

// Returns the stations in their order round the wall loop: by angle
// around their middle.
function ringOrder(stations) {
  const stops = stations.map(stopOf);
  const middle = {
    x: stops.reduce((sum, stop) => sum + stop.x, 0) / stops.length,
    z: stops.reduce((sum, stop) => sum + stop.z, 0) / stops.length,
  };
  const angle = (station) => Math.atan2(stopOf(station).z - middle.z,
    stopOf(station).x - middle.x);
  return [...stations].sort((first, second) =>
    angle(first) - angle(second));
}

// Returns the ride from board to alight (both in stations) the short
// way round the loop: { stops: the stations passed after board, ending
// with alight, blocks: the length along the track }.
function ride(stations, board, alight) {
  const ring = ringOrder(stations);
  const from = ring.indexOf(board), count = ring.length;
  const way = (step) => {
    const stops = [];
    let blocks = 0, at = from;
    while (ring[at] !== alight) {
      const next = (at + step + count) % count;
      blocks += distance(stopOf(ring[at]), stopOf(ring[next]));
      stops.push(ring[next]);
      at = next;
    }
    return { stops, blocks };
  };
  const forward = way(1), back = way(-1);
  return forward.blocks <= back.blocks ? forward : back;
}

// Returns how to go from one spot to another, whichever the learned
// speeds (history: travel.json) say is faster: { mode: "walk", secs }
// or { mode: "train", board, alight, stops, trackBlocks, rideSecs (the
// ride with its boarding), secs (door to door) }. It walks a trip
// under MIN_TRAIN_TRIP, with fewer than two stations, when the same
// station is nearest both ends, or when the train would be no faster.
function plan(from, to, stations, history) {
  const walkSpeed = speed(history, "walk");
  const walk = { mode: "walk", secs: distance(from, to) / walkSpeed };
  if (distance(from, to) < MIN_TRAIN_TRIP || stations.length < 2) return walk;
  const nearest = (spot) => stations.reduce((best, station) =>
    (distance(stopOf(station), spot) < distance(stopOf(best), spot)
      ? station : best));
  const board = nearest(from), alight = nearest(to);
  if (board === alight) return walk;
  const track = ride(stations, board, alight);
  const boarding = learned(history, "train") ? 0 : BOARDING_SECONDS;
  const rideSecs = boarding + track.blocks / speed(history, "train");
  const secs = distance(from, stopOf(board)) / walkSpeed + rideSecs
    + distance(stopOf(alight), to) / walkSpeed;
  if (secs >= walk.secs) return walk;
  return { mode: "train", board, alight, stops: track.stops,
    trackBlocks: track.blocks, rideSecs, secs };
}

// Returns history with a finished trip added (mode, blocks covered,
// seconds taken), and whether it wasted time: it took more than
// WASTED_FACTOR times what was estimated (never with no estimate,
// estimate 0). Older trips count for less
// (KEEP of their weight a trip), so the speeds follow how the town is
// now: a road that got slow makes the train win sooner.
function record(history, mode, blocks, secs, estimate) {
  const trips = history?.[mode] ?? { blocks: 0, secs: 0 };
  const next = { ...history, [mode]: {
    blocks: trips.blocks * KEEP + blocks, secs: trips.secs * KEEP + secs } };
  const wasted = estimate > 0 && secs > estimate * WASTED_FACTOR;
  return { history: next, wasted };
}

module.exports = { plan, record, speed, distance };
