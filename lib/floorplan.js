// Interior floor plans: which spots inside a building can be stood on, which of them form each floor, the stairs and
// ladders that connect the floors, and what is broken (a floor nobody can reach, a stair flight whose steps have the
// floor above in the way). Plans are computed from any block source - the live world (bots' loaded chunks), a scan
// snapshot or a blueprint - and saved to floorplans/<slug>.json. routeWaypoints() turns a plan into indoor waypoints
// (door -> stair bottom -> stair top -> target) that wayfinding walks one by one when the pathfinder gives up.
// Pure functions except save/load; unit tested in test/floorplan.test.js.
const fs = require("fs");
const path = require("path");

const DIR = path.join(__dirname, "..", "floorplans");
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
const bare = (n) => String(n ?? "air").replace(/^minecraft:/, "").replace(/\[.*$/, "");
const props = (n) => Object.fromEntries((String(n).match(/\[(.*)\]/)?.[1] ?? "").split(",").filter(Boolean).map((kv) => kv.split("=")));

// Feet and head may be inside these (doors open; the pathfinder opens them).
const PASS = /^(air|cave_air|void_air|light|short_grass|tall_grass|fern|large_fern|dead_bush|seagrass|snow|.*_carpet|moss_carpet|.*torch|lantern|soul_lantern|.*_sign|.*_banner|.*_button|.*_pressure_plate|lever|.*_door|.*rail|redstone_wire|tripwire|string|ladder|vine|.*_vines(_plant)?|scaffolding|.*(flower|tulip|daisy|orchid|allium|bluet|poppy|dandelion|cornflower|lily_of_the_valley)|.*_sapling|painting|item_frame|glow_item_frame|cobweb|sugar_cane|wheat|carrots|potatoes|beetroots|light_weighted_pressure_plate|heavy_weighted_pressure_plate)$/;
// Not something to stand on even though it is not passable (1.5 tall or not a full top).
const NOT_FLOOR = /(_fence|_fence_gate|_wall|iron_bars|_pane|glass_pane|chain|end_rod|lightning_rod|campfire|pointed_dripstone|water|lava|bubble_column|cactus|magma_block|sweet_berry_bush|powder_snow)$/;
const CLIMB = /^(ladder|vine|scaffolding|.*_vines(_plant)?)$/;

const passable = (n) => PASS.test(bare(n)) || (/_fence_gate$/.test(bare(n)) && props(n).open === "true");
const floorBlock = (n) => { const b = bare(n); return !PASS.test(b) && !NOT_FLOOR.test(b) && b !== "air"; };
const climbable = (n) => CLIMB.test(bare(n));

// get(x,y,z) -> block name (with optional [states]); box = {x1,y1,z1,x2,y2,z2}; entrances = [{x,y,z}] feet positions
function analyze(get, box, { entrances = [], minFloorCells = 10 } = {}) {
  const inBox = (x, y, z) => x >= box.x1 && x <= box.x2 && y >= box.y1 && y <= box.y2 && z >= box.z1 && z <= box.z2;
  const g = (x, y, z) => get(x, y, z) ?? "air";
  const stand = (x, y, z) => passable(g(x, y, z)) && passable(g(x, y + 1, z)) && (floorBlock(g(x, y - 1, z)) || climbable(g(x, y, z)));
  const key = (x, y, z) => `${x},${y},${z}`;

  // every standable feet position
  const cells = new Set();
  for (let x = box.x1; x <= box.x2; x++) for (let z = box.z1; z <= box.z2; z++) for (let y = box.y1 + 1; y <= box.y2; y++)
    if (stand(x, y, z)) cells.add(key(x, y, z));

  // walking moves: flat, step up 1 (needs head room above the start for the jump), drop up to 3, climb ladders
  const moves = (x, y, z) => {
    const out = [];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const X = x + dx, Z = z + dz;
      if (cells.has(key(X, y, Z))) { out.push([X, y, Z]); continue; }
      if (cells.has(key(X, y + 1, Z)) && passable(g(x, y + 2, z))) { out.push([X, y + 1, Z]); continue; }
      for (let d = 1; d <= 3; d++) {
        if (!passable(g(X, y - d + 1, Z)) || !passable(g(X, y + 1, Z))) break;
        if (cells.has(key(X, y - d, Z))) { out.push([X, y - d, Z]); break; }
      }
    }
    if (climbable(g(x, y, z)) || climbable(g(x, y + 1, z))) for (const dy of [1, -1]) if (cells.has(key(x, y + dy, z))) out.push([x, y + dy, z]);
    return out;
  };

  // floors = feet heights with many standable cells; everything else is a stair/ladder cell
  const perY = {};
  for (const c of cells) { const y = +c.split(",")[1]; perY[y] = (perY[y] ?? 0) + 1; }
  // (a real floor has a good share of the biggest floor's area; bumps, furniture tops and roof ridges don't)
  const biggest = Math.max(0, ...Object.values(perY));
  const floorYs = Object.entries(perY).filter(([, n]) => n >= Math.max(minFloorCells, biggest * 0.2)).map(([y]) => +y).sort((a, b) => a - b);

  // reachability from the entrances (or from the lowest floor's first cell)
  let starts = entrances.map((e) => key(Math.floor(e.x), Math.floor(e.y), Math.floor(e.z))).filter((k) => cells.has(k));
  if (!starts.length && floorYs.length) starts = [...cells].filter((c) => +c.split(",")[1] === floorYs[0]).slice(0, 1);
  const prev = new Map(starts.map((s) => [s, null]));
  const q = [...starts];
  while (q.length) {
    const c = q.shift();
    const [x, y, z] = c.split(",").map(Number);
    for (const [X, Y, Z] of moves(x, y, z)) {
      const k = key(X, Y, Z);
      if (!prev.has(k) && inBox(X, Y, Z)) { prev.set(k, c); q.push(k); }
    }
  }

  // stairways: connected groups of reached cells that sit between floors (plus a ladder shaft), with a bottom and a top
  const between = new Set([...prev.keys()].filter((c) => !floorYs.includes(+c.split(",")[1])));
  const seen = new Set(), stairways = [];
  for (const c of between) {
    if (seen.has(c)) continue;
    const group = [], st = [c]; seen.add(c);
    while (st.length) {
      const k = st.pop(); group.push(k);
      const [x, y, z] = k.split(",").map(Number);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const n = key(x + dx, y + dy, z + dz);
        if (!seen.has(n) && between.has(n)) { seen.add(n); st.push(n); }
      }
    }
    const pts = group.map((k) => k.split(",").map(Number)).sort((a, b) => a[1] - b[1]);
    const lo = pts[0], hi = pts[pts.length - 1];
    const below = floorYs.filter((y) => y <= lo[1]).pop(), above = floorYs.find((y) => y >= hi[1]);
    // a real flight starts right above one floor and ends right below the next one (not a bump on the same floor)
    if (below === undefined || above === undefined || below === above || lo[1] - below > 1 || above - hi[1] > 1) continue;
    const ladder = pts.some(([x, y, z]) => climbable(g(x, y, z)));
    stairways.push({ kind: ladder ? "ladder" : "stairs", from: below, to: above, bottom: { x: lo[0], y: lo[1], z: lo[2] }, top: { x: hi[0], y: hi[1], z: hi[2] }, cells: pts.length });
  }

  // a floor with a ceiling over most of it is indoors; open roof tops only count when someone can walk up there
  const roofed = (c) => { const [x, y, z] = c.split(",").map(Number); for (let k = y + 2; k <= Math.min(box.y2 + 4, y + 10); k++) if (!passable(g(x, k, z))) return true; return false; };
  const floors = floorYs.map((y) => {
    const all = [...cells].filter((c) => +c.split(",")[1] === y), reached = all.filter((c) => prev.has(c));
    return { y, cells: all.length, reached: reached.length, indoor: all.filter(roofed).length >= all.length * 0.5 };
  }).filter((f) => f.indoor || f.reached > 0).map((f, i) => ({ n: i + 1, ...f }));
  const problems = [];
  for (const f of floors) if (f.reached === 0 && starts.length) problems.push({ kind: "unreachable floor", floor: f.n, y: f.y, detail: `floor ${f.n} (feet y ${f.y}) cannot be walked to from the entrance` });
  for (const p of blockedStairs(g, box)) problems.push(p);
  return { box, entrances: starts, floors, stairways, problems, cells: [...prev.keys()], prev };
}

// The building around a door: columns with something solid overhead (a roof or an upper floor), flood-filled from
// the door, as a box with a 2-block margin. Keeps lawns, streets and the neighbours out of the plan.
function footprint(get, box, door) {
  const roofed = (x, z) => { for (let y = Math.floor(door.y) + 2; y <= box.y2; y++) if (!passable(get(x, y, z) ?? "air")) return true; return false; };
  const k = (x, z) => `${x},${z}`;
  const seen = new Set(), st = [];
  for (let r = 0; r <= 3 && !st.length; r++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
    const x = Math.floor(door.x) + dx, z = Math.floor(door.z) + dz;
    if (!st.length && roofed(x, z)) { st.push([x, z]); seen.add(k(x, z)); }
  }
  let x1 = Infinity, x2 = -Infinity, z1 = Infinity, z2 = -Infinity;
  while (st.length) {
    const [x, z] = st.pop();
    x1 = Math.min(x1, x); x2 = Math.max(x2, x); z1 = Math.min(z1, z); z2 = Math.max(z2, z);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const X = x + dx, Z = z + dz;
      if (X < box.x1 || X > box.x2 || Z < box.z1 || Z > box.z2 || seen.has(k(X, Z))) continue;
      seen.add(k(X, Z));
      if (roofed(X, Z)) st.push([X, Z]);
    }
  }
  if (x1 === Infinity) return box;
  return { x1: Math.max(box.x1, x1 - 2), x2: Math.min(box.x2, x2 + 2), y1: box.y1, y2: box.y2, z1: Math.max(box.z1, z1 - 2), z2: Math.min(box.z2, z2 + 2) };
}

// Where a bed can go inside the building around `anchor` (a spot inside, e.g. an existing bed or the inside of the
// door): two neighbouring floor spots with a roof over them, reachable from the anchor, not on a stair or a street
// path, not next to a door, the head against a wall - and only if the room stays walkable around it (the spots next to
// the bed can still reach each other without walking over it). Returns { foot, head, facing } or null.
const DIRS = [["north", 0, -1], ["south", 0, 1], ["east", 1, 0], ["west", -1, 0]];
function bedSpot(get, anchor, { radius = 12, avoid = new Set(), near = null } = {}) {
  const a = { x: Math.floor(anchor.x), y: Math.floor(anchor.y), z: Math.floor(anchor.z) };
  const g = (x, y, z) => get(x, y, z) ?? "air";
  const box = footprint(g, { x1: a.x - radius, x2: a.x + radius, z1: a.z - radius, z2: a.z + radius, y1: a.y - 6, y2: a.y + 14 }, a);
  const plan = analyze(g, box, { entrances: [a], minFloorCells: 4 });
  const cells = new Set(plan.cells);
  const floorYs = new Set(plan.floors.map((f) => f.y));
  const has = (x, y, z) => cells.has(`${x},${y},${z}`);
  // A real ceiling, not a roof far above: a solid block within y+2..y+5
  // above the cell. Leaves are not passable, so they would count, but
  // a leaf-only canopy is not a real ceiling: a non-leaf solid is.
  const roofed = (x, y, z) => {
    for (let k = y + 2; k <= y + 5; k++) {
      const at = bare(g(x, k, z));
      if (!passable(at) && !/_leaves$/.test(at)) return true;
    }
    return false;
  };
  const nearDoor = (x, y, z) => { for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) if (/_door$/.test(bare(g(x + dx, y, z + dz)))) return true; return false; };
  const solidAt = (x, y, z) => !passable(g(x, y, z));
  // keep a clear block around stairs and ladders (the bottom step must stay free to walk onto)
  const nearStairs = (x, y, z) => { for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const dy of [0, -1]) if (/(_stairs|ladder)$/.test(bare(g(x + dx, y + dy, z + dz)))) return true; return false; };
  const ok = (x, y, z) => has(x, y, z) && floorYs.has(y) && roofed(x, y, z) && !nearDoor(x, y, z) && !avoid.has(`${x},${y},${z}`) && !avoid.has(`${x},${y - 1},${z}`) &&
    !/_bed$/.test(bare(g(x, y, z))) && !/(_stairs|_slab|ladder|dirt_path|_bed|chest|barrel|_table|furnace|smoker|_fence|_wall)$/.test(bare(g(x, y - 1, z))) && !nearStairs(x, y, z);
  // the bed's neighbours must stay connected to each other without the two bed spots (local check, 5-block window)
  const keepsWalkway = (p1, p2) => {
    const blocked = new Set([`${p1.x},${p1.y},${p1.z}`, `${p2.x},${p2.y},${p2.z}`]);
    const around = [];
    for (const p of [p1, p2]) for (const [, dx, dz] of DIRS) { const k = `${p.x + dx},${p.y},${p.z + dz}`; if (cells.has(k) && !blocked.has(k)) around.push(k); }
    if (around.length <= 1) return around.length === 1;
    const win = (k) => { const [x, , z] = k.split(",").map(Number); return Math.abs(x - p1.x) <= 4 && Math.abs(z - p1.z) <= 4; };
    const seen = new Set([around[0]]), q = [around[0]];
    while (q.length) { const [x, y, z] = q.shift().split(",").map(Number); for (const [, dx, dz] of DIRS) { const k = `${x + dx},${y},${z + dz}`; if (cells.has(k) && !blocked.has(k) && !seen.has(k) && win(k)) { seen.add(k); q.push(k); } } }
    return around.every((k) => seen.has(k));
  };
  const cands = [];
  for (const c of cells) {
    const [x, y, z] = c.split(",").map(Number);
    if (!ok(x, y, z)) continue;
    for (const [facing, dx, dz] of DIRS) {
      const hx = x + dx, hz = z + dz;
      if (!ok(hx, y, hz)) continue;
      if (!solidAt(hx + dx, y, hz + dz)) continue;              // head against a wall
      const foot = { x, y, z }, head = { x: hx, y, z: hz };
      if (!keepsWalkway(foot, head)) continue;
      const sideWalls = [[dz, dx], [-dz, -dx]].filter(([sx, sz]) => solidAt(x + sx, y, z + sz) || solidAt(hx + sx, y, hz + sz)).length;
      const score = sideWalls * 2 + (near ? -Math.hypot(hx - near.x, hz - near.z) / 4 : 0) + Math.hypot(hx - a.x, hz - a.z) / 10;
      cands.push({ foot, head, facing, score });
    }
  }
  cands.sort((p, q) => q.score - p.score);
  // whole-house check: with the bed placed, every floor and every stairway must still be reachable (a bed in front of
  // the bottom step cuts off the upper floor, which the local check can't see)
  const reachSig = (pl) => ({ floors: pl.floors.map((f) => [f.y, f.reached]), stairs: pl.stairways.length });
  const before = reachSig(plan);
  for (const c of cands.slice(0, 25)) {
    const over = new Map([[`${c.foot.x},${c.foot.y},${c.foot.z}`, `red_bed[facing=${c.facing},part=foot]`], [`${c.head.x},${c.head.y},${c.head.z}`, `red_bed[facing=${c.facing},part=head]`]]);
    const after = reachSig(analyze((x, y, z) => over.get(`${x},${y},${z}`) ?? g(x, y, z), box, { entrances: [a], minFloorCells: 4 }));
    const lostFloor = before.floors.some(([y, n]) => { const m = after.floors.find(([y2]) => y2 === y)?.[1] ?? 0; return n > 0 && m < n - 6; });
    if (!lostFloor && after.stairs >= before.stairs) return { foot: c.foot, head: c.head, facing: c.facing, box };
  }
  return null;
}

// A stair flight = stair blocks that climb one up per step in their facing direction. Every step of a flight needs three
// free blocks above it: feet + head of whoever stands on it, plus the block the head sweeps through while stepping up to
// the next step. A floor or ceiling there is the classic "the floor above blocks the stairs" mistake.
const STEP = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
function flightSteps(get, box) {
  const steps = [];
  for (let x = box.x1; x <= box.x2; x++) for (let y = box.y1; y <= box.y2; y++) for (let z = box.z1; z <= box.z2; z++) {
    const n = get(x, y, z);
    if (!/_stairs$/.test(bare(n))) continue;
    const p = props(n);
    if (p.half === "top") continue;
    const d = STEP[p.facing];
    if (!d) continue;
    const up = get(x + d[0], y + 1, z + d[1]), down = get(x - d[0], y - 1, z - d[1]);
    const upIsStep = /_stairs$/.test(bare(up)) && props(up).facing === p.facing, downIsStep = /_stairs$/.test(bare(down)) && props(down).facing === p.facing;
    if (!upIsStep && !downIsStep) continue;
    // walk down to the flight's lowest step; it is a walkable flight (not roof shingles) only when a person can stand
    // right in front of that bottom step
    let bx = x, by = y, bz = z;
    for (;;) { const n2 = get(bx - d[0], by - 1, bz - d[1]); if (/_stairs$/.test(bare(n2)) && props(n2).facing === p.facing && props(n2).half !== "top") { bx -= d[0]; by--; bz -= d[1]; } else break; }
    const ax = bx - d[0], az = bz - d[1];
    const approach = passable(get(ax, by, az)) && passable(get(ax, by + 1, az)) && floorBlock(get(ax, by - 1, az));
    if (approach) steps.push({ x, y, z, facing: p.facing });
  }
  return steps;
}
// Returns the flights among flightSteps() steps: runs that climb one up
// per step in their facing direction, bottom step first, each with the
// feet cells of its landings: bottom (in front of the bottom step) and
// top (past the top step, on the floor one up from it, or level with it
// when get(x, y, z) -> block name shows no floor there). A 2-wide flight
// is two runs.
function flights(get, steps) {
  const key = (step) => `${step.x},${step.y},${step.z},${step.facing}`;
  const byKey = new Map(steps.map((step) => [key(step), step]));
  const out = [];
  for (const first of steps) {
    const [dx, dz] = STEP[first.facing];
    const nextStep = (step) => byKey.get(key({ ...step, x: step.x + dx,
      y: step.y + 1, z: step.z + dz }));
    if (byKey.has(key({ ...first, x: first.x - dx, y: first.y - 1,
      z: first.z - dz }))) continue;
    const run = [first];
    for (let step = nextStep(first); step; step = nextStep(step)) {
      run.push(step);
    }
    const last = run[run.length - 1], x = last.x + dx, z = last.z + dz;
    const y = last.y + (floorBlock(get(x, last.y + 1, z)) ? 2 : 1);
    out.push({ steps: run,
      bottom: { x: first.x - dx, y: first.y, z: first.z - dz },
      top: { x, y, z } });
  }
  return out;
}
// Returns one sentence per problem that keeps a person from walking a
// flight (flights()) in the world as it stands, get(x, y, z) -> block
// name: a step that is not a stair, a step without three free blocks
// above it, a landing without room for feet and head or without a
// floor. Empty when the flight is walkable.
function flightProblems(get, flight) {
  const out = [], at = (cell) => `${cell.x} ${cell.y} ${cell.z}`;
  for (const step of flight.steps) {
    const block = bare(get(step.x, step.y, step.z));
    if (!/_stairs$/.test(block)) {
      out.push(`the step at ${at(step)} is ${block}`);
    }
    const dy = [1, 2, 3].find((up) =>
      !passable(get(step.x, step.y + up, step.z)));
    if (dy) {
      out.push(`the step at ${at(step)} has `
        + `${bare(get(step.x, step.y + dy, step.z))} ${dy} above it`);
    }
  }
  for (const [end, cell] of [["bottom", flight.bottom],
    ["top", flight.top]]) {
    if (!passable(get(cell.x, cell.y, cell.z))
      || !passable(get(cell.x, cell.y + 1, cell.z))
      || !floorBlock(get(cell.x, cell.y - 1, cell.z))) {
      out.push(`no room to stand at the ${end} of the stairs, ${at(cell)}`);
    }
  }
  return out;
}
function blockedStairs(get, box) {
  const out = [];
  for (const s of flightSteps(get, box)) {
    const bad = [1, 2, 3].filter((dy) => !passable(get(s.x, s.y + dy, s.z)));
    const where = { 1: "on it", 2: "where your head goes", 3: "where your head goes stepping up" };
    if (bad.length) out.push({ kind: "blocked stair", x: s.x, y: s.y, z: s.z, detail: `stair step at ${s.x} ${s.y} ${s.z} has ${bare(get(s.x, s.y + bad[0], s.z))} ${where[bad[0]]}`, clear: bad.map((dy) => [s.x, s.y + dy, s.z]) });
  }
  return out;
}

// For a blueprint being built (Map "x,y,z" -> "minecraft:block"): carve the head room above every stair step so the
// floor above can't block the flight. Returns how many blocks were cleared.
function fixStairHeadroom(cells) {
  const get = (x, y, z) => cells.get(`${x},${y},${z}`) ?? "air";
  let x1 = Infinity, y1 = Infinity, z1 = Infinity, x2 = -Infinity, y2 = -Infinity, z2 = -Infinity;
  for (const k of cells.keys()) { const [x, y, z] = k.split(",").map(Number); x1 = Math.min(x1, x); y1 = Math.min(y1, y); z1 = Math.min(z1, z); x2 = Math.max(x2, x); y2 = Math.max(y2, y); z2 = Math.max(z2, z); }
  let n = 0;
  for (const p of blockedStairs(get, { x1, y1, z1, x2, y2, z2 })) for (const [x, y, z] of p.clear) {
    const k = `${x},${y},${z}`;
    if (cells.has(k) && !passable(cells.get(k))) { cells.set(k, "minecraft:air"); n++; }
  }
  return n;
}

// Indoor waypoints from one spot to another over a plan: walk the plan's graph and keep the points where the height
// changes (stair bottoms/tops, ladder ends) plus the target.
function routeWaypoints(plan, from, to) {
  const cells = new Set(plan.cells);
  const key = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
  const nearest = (p) => {
    const k = key(p); if (cells.has(k)) return k;
    let best = null, bd = Infinity;
    for (const c of cells) { const [x, y, z] = c.split(",").map(Number); const d = Math.abs(x - p.x) + Math.abs(y - p.y) * 2 + Math.abs(z - p.z); if (d < bd) { bd = d; best = c; } }
    return bd <= 6 ? best : null;
  };
  const a = nearest(from), b = nearest(to);
  if (!a || !b) return null;
  const adj = (c) => {
    const [x, y, z] = c.split(",").map(Number), out = [];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0, 0]]) for (const dy of [-3, -2, -1, 0, 1]) {
      if (!dx && !dz && !dy) continue;
      if (!dx && !dz && Math.abs(dy) !== 1) continue;
      const k = `${x + dx},${y + dy},${z + dz}`;
      if (cells.has(k)) out.push(k);
    }
    return out;
  };
  const prev = new Map([[a, null]]), q = [a];
  while (q.length && !prev.has(b)) { const c = q.shift(); for (const n of adj(c)) if (!prev.has(n)) { prev.set(n, c); q.push(n); } }
  if (!prev.has(b)) return null;
  const pathCells = [];
  for (let c = b; c; c = prev.get(c)) pathCells.unshift(c.split(",").map(Number));
  // keep the last spot on a floor before a flight (bottom) and the first spot on the next floor (top), then the target
  const floorYs = new Set((plan.floors ?? []).map((f) => f.y));
  const out = [];
  let last = pathCells[0];
  for (const c of pathCells.slice(1)) {
    if (!floorYs.has(c[1])) continue;
    if (c[1] !== last[1]) { out.push(last, c); }
    last = c;
  }
  out.push(pathCells[pathCells.length - 1]);
  return out.filter((c, i) => !i || c.join() !== out[i - 1].join()).map(([x, y, z]) => ({ x, y, z }));
}

function summary(plan, name = "") {
  const f = plan.floors.map((x) => `floor ${x.n} (y ${x.y}): ${x.reached}/${x.cells} spots reachable`).join("; ");
  const s = plan.stairways.map((x) => `${x.kind} floor y${x.from}->y${x.to} from ${x.bottom.x} ${x.bottom.y} ${x.bottom.z} to ${x.top.x} ${x.top.y} ${x.top.z}`).join("; ");
  const p = plan.problems.slice(0, 6).map((x) => x.detail).join("; ");
  return `${name ? name + ": " : ""}${plan.floors.length} floor(s) - ${f}. Ways up: ${s || "none"}.${p ? ` Problems: ${p}${plan.problems.length > 6 ? ` (+${plan.problems.length - 6} more)` : ""}.` : " No problems found."}`;
}

function save(name, plan, extra = {}) {
  fs.mkdirSync(DIR, { recursive: true });
  const { prev, ...rest } = plan;
  const file = path.join(DIR, `${slug(name)}.json`);
  fs.writeFileSync(file, JSON.stringify({ name, at: new Date().toISOString(), ...extra, ...rest }));
  return file;
}
function load(name) { try { return JSON.parse(fs.readFileSync(path.join(DIR, `${slug(name)}.json`), "utf8")); } catch { return null; } }
function all() { try { return fs.readdirSync(DIR).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(DIR, f), "utf8"))); } catch { return []; } }
// the saved plan whose box contains a point (for wayfinding)
function containing(p) {
  return all().find((pl) => pl.box && p.x >= pl.box.x1 && p.x <= pl.box.x2 + 1 && p.z >= pl.box.z1 && p.z <= pl.box.z2 + 1 && p.y >= pl.box.y1 && p.y <= pl.box.y2) ?? null;
}

// A solid block to build a foundation or a support pillar from, matching a design's block: oak stairs -> oak planks.
function foundationBlock(block) {
  const name = String(block ?? "").replace(/^minecraft:/, "").replace(/\[.*$/, "");
  if (/lantern|torch|chain|sign|banner|pane|bars|fence|door|carpet|rod|glass|leaves|bed|chest|table|furnace|barrel|ladder|button|pot|candle/.test(name)) return "minecraft:stone_bricks";
  const m = name.match(/^(.*?)_(stairs|slab)$/);
  if (!m) return `minecraft:${name}`;
  if (/^(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo|crimson|warped)$/.test(m[1])) return `minecraft:${m[1]}_planks`;
  if (/brick$/.test(m[1])) return `minecraft:${m[1]}s`;
  return "minecraft:stone_bricks";
}

// Make a design stand on the ground (cells: "x,y,z" -> block, edited in place):
// - the lowest block goes to y 0, so the build is not lifted off its site;
// - pieces not joined to the bottom layer by faces are dropped (they would hang in the air);
// - a column more than 3 blocks up and more than 2 columns from one that reaches the ground (a ramp or walkway in
//   mid-air) gets a solid underside down to y 0.
function groundDesign(cells) {
  const solid = [...cells].filter(([, b]) => b !== "minecraft:air").map(([k, b]) => [k.split(",").map(Number), b]);
  if (!solid.length) return { lowered: 0, dropped: 0, filled: 0 };
  const lowered = Math.min(...solid.map(([[, y]]) => y));
  const keep = new Map(solid.map(([[x, y, z], b]) => [`${x},${y - lowered},${z}`, b]));
  const seen = new Set([...keep.keys()].filter((k) => k.split(",")[1] === "0"));
  const queue = [...seen];
  while (queue.length) {
    const [x, y, z] = queue.pop().split(",").map(Number);
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const n = `${x + dx},${y + dy},${z + dz}`;
      if (keep.has(n) && !seen.has(n)) { seen.add(n); queue.push(n); }
    }
  }
  const dropped = keep.size - seen.size;
  const lowest = new Map();
  for (const k of seen) {
    const [x, y, z] = k.split(",").map(Number);
    const c = `${x},${z}`;
    if (!lowest.has(c) || y < lowest.get(c).y) lowest.set(c, { y, block: keep.get(k) });
  }
  const grounded = [...lowest].filter(([, v]) => v.y === 0).map(([c]) => c.split(",").map(Number));
  const fills = [];
  for (const [c, { y, block }] of lowest) {
    if (y <= 3) continue;
    const [x, z] = c.split(",").map(Number);
    if (grounded.some(([gx, gz]) => Math.max(Math.abs(gx - x), Math.abs(gz - z)) <= 2)) continue;
    for (let fy = 0; fy < y; fy++) fills.push([`${x},${fy},${z}`, foundationBlock(block)]);
  }
  for (const k of [...cells.keys()]) if (cells.get(k) !== "minecraft:air") cells.delete(k);
  for (const k of seen) cells.set(k, keep.get(k));
  for (const [k, b] of fills) if (!cells.has(k) || cells.get(k) === "minecraft:air") cells.set(k, b);
  return { lowered, dropped, filled: fills.length };
}

module.exports = { groundDesign, foundationBlock, analyze, footprint, bedSpot,
  blockedStairs, flightSteps, flights, flightProblems, fixStairHeadroom,
  routeWaypoints, summary, save, load, all, containing, passable, floorBlock,
  FLOORPLAN_DIR: DIR };
