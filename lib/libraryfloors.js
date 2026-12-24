// The library tower's floors (behaviors.json libraryFloors, their spots
// from config/areas.json) and which villager keeps each floor: one
// librarian per floor. Pure: lib/villagers.js does the server commands.

// Returns { floors, box, maxSummons } for the config, or null when the
// config, its floors, its box or its area is missing, when the box's
// x1..x2 or z1..z2 is not a range of numbers, when maxSummons is not a
// whole number of at least 0, or when areas.json places none of its
// floors. floors: { key, name, topic, city, x, y, z } sorted by y (city:
// the city places the topic relates to, or undefined), only the floors
// that areas.json places.
function floorsOf(config, areas) {
  const spots = areas?.[config?.area]?.areas;
  if (!config?.floors || !config.box || !spots) return null;
  const { x1, x2, z1, z2 } = config.box;
  const range = (low, high) => Number.isFinite(low) && Number.isFinite(high)
    && low <= high;
  if (!range(x1, x2) || !range(z1, z2)) return null;
  const maxSummons = config.maxSummons ?? 2;
  if (!Number.isInteger(maxSummons) || maxSummons < 0) return null;
  const floors = Object.entries(config.floors)
    .filter(([key]) => spots[key])
    .map(([key, floor]) => ({ key, name: floor.name, topic: floor.topic,
      city: floor.city, x: spots[key].x, y: spots[key].y, z: spots[key].z }))
    .sort((low, high) => low.y - high.y);
  if (!floors.length) return null;
  return { floors, box: config.box, maxSummons };
}

// Returns the house a floor's librarian lives in: "planetarium floor 4",
// and "planetarium" for the top floor.
const houseOf = (key) => (key === "planetarium" ? key : `planetarium ${key}`);

// Returns whether position (an entity position, or a block's) stands on
// a block of box, both ends included.
const inBox = (box, position) => !!position
  && Math.floor(position.x) >= box.x1 && Math.floor(position.x) <= box.x2
  && Math.floor(position.z) >= box.z1 && Math.floor(position.z) <= box.z2;

// Returns the key of the floor that position is on, or null when it is
// outside the tower or below its first floor. A floor runs up to the
// next floor's y; the top floor runs to the top of the tower.
function floorAt(library, position) {
  if (!inBox(library.box, position)) return null;
  const on = library.floors.filter((floor) => position.y >= floor.y).at(-1);
  return on?.key ?? null;
}

// Returns the villagers that may take an empty floor: grown-up
// librarians or villagers with no job, in the tower, librarians first.
// Other workers keep their jobs.
function spares(library, villagers) {
  const ok = (villager) => !villager.isBaby
    && inBox(library.box, villager.last)
    && ["librarian", "none"].includes(villager.profession);
  const isLibrarian = (villager) => villager.profession === "librarian";
  return villagers.filter(ok)
    .sort((one, other) => isLibrarian(other) - isLibrarian(one));
}

// Returns what the next check does to keep one librarian per floor:
//   release: villagers that keep a floor that already has a keeper (or
//            is gone from the config) and get no other floor; they stop
//            keeping it;
//   assign:  [{ villager, floor }] spares in the tower moved to the
//            empty floors, lowest floor first; a released villager in
//            the tower is a spare too;
//   summon:  floors still empty after that, at most library.maxSummons.
// villagers: the registry's living villagers (status not "gone").
function staffPlan(library, villagers) {
  const keeper = new Map(), released = [];
  for (const villager of villagers.filter((each) => each.floor)) {
    const known = library.floors.some((floor) => floor.key === villager.floor);
    if (known && !keeper.has(villager.floor)) {
      keeper.set(villager.floor, villager);
    } else released.push(villager);
  }
  const keepers = new Set(keeper.values());
  const empty = library.floors.filter((floor) => !keeper.has(floor.key));
  const free = spares(library,
    villagers.filter((villager) => !keepers.has(villager)));
  const assign = empty.slice(0, free.length)
    .map((floor, index) => ({ villager: free[index], floor }));
  const moved = new Set(assign.map((each) => each.villager));
  const release = released.filter((villager) => !moved.has(villager));
  const summon = empty.slice(free.length,
    free.length + library.maxSummons);
  return { release, assign, summon };
}

// Returns true when position (where a floor's keeper stands or works) is
// not on the keeper's floor; false for a villager that keeps no floor or
// a floor the config no longer has (staffPlan releases it).
const offFloor = (library, villager, position) =>
  library.floors.some((floor) => floor.key === villager.floor)
  && floorAt(library, position) !== villager.floor;

module.exports = { floorsOf, houseOf, floorAt, staffPlan, offFloor };
