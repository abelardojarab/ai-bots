// The train to the mine (config/behaviors.json "mineLine"): a line from the
// city's west wall to the Mining Company, the mine and along the upper
// tunnel. Its stations are listed in track order, the city's first. It is
// not part of the wall railway, whose stations form a ring
// (lib/travel.js).

// a place this near a station belongs to it, blocks, height included: the
// mine lies below open country
const SERVED_BLOCKS = 40;

// Returns the station that serves point: the nearest one within
// SERVED_BLOCKS, else the city's, the first.
function stationFor(stations, point) {
  const away = ({ dispenser: [x, y, z] }) =>
    Math.hypot(x - point.x, y - point.y, z - point.z);
  const nearest = [...stations]
    .sort((first, second) => away(first) - away(second))[0];
  return away(nearest) <= SERVED_BLOCKS ? nearest : stations[0];
}

// Returns the ride from one point to another as { board, stops }, stops
// being the stations after board up to the last one; null when there is no
// line or both points belong to the same station.
function planRide(line, from, to) {
  if (!line) return null;
  const { stations } = line;
  return rideBetween(stations, stationFor(stations, from),
    stationFor(stations, to));
}

// Returns the ride between two of stations, as planRide() does.
function rideBetween(stations, board, alight) {
  const start = stations.indexOf(board), end = stations.indexOf(alight);
  if (start === end) return null;
  const stops = start < end ? stations.slice(start + 1, end + 1)
    : stations.slice(end, start).reverse();
  return { board, stops };
}

// Returns the last cell of the upper tunnel, x, y, z, as a stop. It has no
// button and no cart chest: the rider picks the cart up here, and sets it
// down again for the way home.
function tunnelStop({ x, y, z }) {
  return { name: "the end of the tunnel", dispenser: [x, y, z],
    stop: [[x, y, z], [x + 1, y, z]] };
}

// Returns how many cells of the upper tunnel the train reaches, from what
// mining.json holds: all, or up to the first one that has no rail because a
// chest or the like was left in it.
function railCells({ upperLength, railGap }) {
  return railGap ?? upperLength;
}

module.exports = { planRide, rideBetween, tunnelStop, railCells };
