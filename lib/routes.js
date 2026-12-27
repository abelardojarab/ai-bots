// Road routes: a walkability grid of the walled city (built by an NPC
// going round the city) and an A* planner
// that prefers roads and open decks, so every NPC walks the same sensible routes to the main places.
const path = require("path");
const { Vec3 } = require("vec3");
const { log, sleep, withTimeout, rcon, readJSON, writeJSON } = require("./core");

const { markOnGrid } = require("./gates");

const DIR = path.join(__dirname, "..");
const GRID_PATH = path.join(DIR, "walkgrid.json");
const ROUTES_PATH = path.join(DIR, "routes.json");

const ROAD = /^(dirt_path|gravel|cobblestone|mossy_cobblestone|stone_bricks|cracked_stone_bricks|mossy_stone_bricks|smooth_stone|polished_andesite|andesite|spruce_planks|oak_planks|birch_planks|dark_oak_planks|prismarine_bricks|smooth_quartz|quartz_block|chiseled_stone_bricks|stone|bricks|cut_sandstone|mud_bricks)$/;
const SOFT = /^(grass_block|dirt|coarse_dirt|podzol|moss_block|sand|red_sand|snow_block|rooted_dirt|mycelium|clay)$/;
const FEET_OK = /^(air|cave_air|void_air|light|short_grass|tall_grass|fern|large_fern|dead_bush|snow|seagrass|.*_carpet|.*(flower|tulip|daisy|orchid|allium|bluet|poppy|dandelion|cornflower|lily_of_the_valley|rose_bush|lilac|peony|sunflower|torchflower|pitcher_plant|wildflowers|leaf_litter)|.*_sign|.*_banner|.*_button|.*_pressure_plate|torch|wall_torch|soul_torch|soul_wall_torch|redstone_torch|redstone_wall_torch|tripwire|redstone_wire|lever|vine|sugar_cane|.*_sapling)$/;
// a wooden door is a way through (walkRoute opens the doors on its way); without this the grid saw the roof above
// each door, so the inside of a hut was an island and an NPC that went in had no planned way back out
const DOOR = /^(?!iron_door$)[a-z_]+_door$/;
// a flower pot is in the way, also when its plant's name is in FEET_OK
const POT = /^(flower_pot$|potted_)/;
const passable = (name) => !POT.test(name)
  && (FEET_OK.test(name) || DOOR.test(name));
// a fence or wall is 1.5 blocks high: nobody steps up onto it
const TOO_HIGH = /_(fence|wall)$/;
const BAD_GROUND = /water|lava|magma|campfire|cactus|fire|sweet_berry|farmland|rail|powder_snow|scaffolding|_leaves$/;

// Returns whether a bot can stand on ground with its feet in feet and its
// head in head: feet and head passable (no pots), ground and feet not
// harmful (BAD_GROUND), ground not a pot or fence/wall, and ground solid
// (a block, slab, stairs or dirt_path).
function standable(ground, feet, head) {
  if (!passable(feet.name) || !passable(head.name)) return false;
  if (BAD_GROUND.test(ground.name) || BAD_GROUND.test(feet.name)) return false;
  if (POT.test(ground.name) || TOO_HIGH.test(ground.name)) return false;
  return ground.boundingBox === "block"
    || /slab|stairs|dirt_path/.test(ground.name);
}

class Routes {
  constructor(team) {
    this.team = team;
    this.districts = () => []; // what the mayor added (landoffice.js)
    this.grid = readJSON(GRID_PATH, null);
    this.cache = readJSON(ROUTES_PATH, {});
    if (this.grid) { this.grid.y = Int16Array.from(this.grid.y); this.grid.cost = Float32Array.from(this.grid.cost); }
    if (this.grid) this.markGates();
  }
  // Puts the city gates on the grid. When that changes it, the routes found
  // before are dropped: they go round the gates.
  markGates() {
    if (markOnGrid(this.grid, this.team.behaviors.gates)) this.cache = {};
  }
  hasGrid() { return !!this.grid; }

  // ---------- surveying ----------
  bounds() {
    const xs = this.team.behaviors.walls.outer.map((p) => p[0]), zs = this.team.behaviors.walls.outer.map((p) => p[1]);
    // the parts of town outside the walls (port, Titanic, ...) are mapped too
    for (const r of [...(this.team.behaviors.cityOutsideWalls ?? []), ...(this.team.behaviors.freeRoam ?? []),
      ...this.districts()]) {
      if (r.x1 === undefined || r.x2 - r.x1 > 400) continue;
      xs.push(r.x1, r.x2); zs.push(r.z1, r.z2);
    }
    return { x1: Math.min(...xs) - 4, x2: Math.max(...xs) + 4, z1: Math.min(...zs) - 4, z2: Math.max(...zs) + 4 };
  }
  cellAt(blockAt, x, z) {
    for (let fy = 64; fy <= 78; fy++) {
      const ground = blockAt(x, fy - 1, z), feet = blockAt(x, fy, z), head = blockAt(x, fy + 1, z);
      if (!ground || !feet || !head) return null;
      if (!standable(ground, feet, head)) continue;
      // dirt paths are the preferred roads; paved decks/plazas are fine; lawns cost a lot so routes stick to paths
      let cost = ground.name === "dirt_path" ? 1 : ROAD.test(ground.name) ? 1.6 : /stairs|slab/.test(ground.name) ? 1.8 : SOFT.test(ground.name) ? 30 : 6;
      // prefer the open air over walking through buildings
      for (let dy = 2; dy <= 6; dy++) {
        const above = blockAt(x, fy + dy, z);
        if (above && above.name !== "air" && above.name !== "light" && above.name !== "cave_air") { cost += 3; break; }
      }
      return { y: fy, cost, path: ground.name === "dirt_path" };
    }
    return { y: -999, cost: 0 };
  }
  async remap(ai) {
    const b = this.bounds();
    const w = b.x2 - b.x1 + 1, h = b.z2 - b.z1 + 1;
    const y = new Int16Array(w * h).fill(-999), cost = new Float32Array(w * h), done = new Uint8Array(w * h);
    const pathCells = [], doors = new Map();
    const blockAt = (x, yy, z) => ai.bot.blockAt(new Vec3(x, yy, z));
    log("routes", `${ai.name} is surveying the city from the ground `
      + `(${w}x${h})`);
    for (let sx = b.x1 + 40; sx <= b.x2 + 40; sx += 80) {
      for (let sz = b.z1 + 40; sz <= b.z2 + 40; sz += 80) {
        await ai.hopToGround(Math.min(sx, b.x2), Math.min(sz, b.z2));
        await sleep(2500);
        await withTimeout(ai.bot.waitForChunksToLoad(), 20000).catch(() => {});
        await sleep(1500);
        for (let x = Math.max(b.x1, sx - 56); x <= Math.min(b.x2, sx + 56); x++) {
          for (let z = Math.max(b.z1, sz - 56); z <= Math.min(b.z2, sz + 56); z++) {
            const i = (z - b.z1) * w + (x - b.x1);
            if (done[i]) continue;
            const c = this.cellAt(blockAt, x, z);
            if (!c) continue;
            done[i] = 1; y[i] = c.y; cost[i] = c.cost;
            if (c.path) pathCells.push([x, c.y - 1, z]);
            for (let dy = 64; dy <= 140; dy++) {
              const b = blockAt(x, dy, z);
              if (!b || !/_door$/.test(b.name) || b.name === "iron_door") continue;
              const pr = b.getProperties();
              if (pr.half !== "lower") continue;
              const up = blockAt(x, dy + 1, z);
              const st = (bb) => `minecraft:${bb.name}[${Object.entries(bb.getProperties()).map(([k, v]) => `${k}=${v}`).join(",")}]`;
              doors.set(`${x},${dy},${z}`, { x, y: dy, z, facing: pr.facing, lower: st(b), upper: up && /_door$/.test(up.name) ? st(up) : null });
            }
          }
        }
      }
    }
    let walk = 0, missing = 0;
    for (let i = 0; i < done.length; i++) { if (!done[i]) missing++; else if (cost[i] > 0) walk++; }
    this.grid = { ...b, w, h, y, cost, at: new Date().toISOString() };
    markOnGrid(this.grid, this.team.behaviors.gates);
    writeJSON(GRID_PATH, { ...b, w, h, y: Array.from(y), cost: Array.from(cost), at: this.grid.at });
    writeJSON(path.join(DIR, "paths.json"), { at: this.grid.at, cells: pathCells });
    writeJSON(path.join(DIR, "doors.json"), { at: this.grid.at, doors: [...doors.values()] });
    this.cache = {};
    writeJSON(ROUTES_PATH, this.cache);
    log("routes", `grid ready: ${walk} walkable cells, ${missing} not loaded, ${pathCells.length} path blocks, ${doors.size} doors recorded`);
    return { walk, missing };
  }

  // ---------- planning ----------
  idx(x, z) {
    const g = this.grid;
    if (x < g.x1 || x > g.x2 || z < g.z1 || z > g.z2) return -1;
    return (z - g.z1) * g.w + (x - g.x1);
  }
  walkable(x, z) { const i = this.idx(x, z); return i >= 0 && this.grid.cost[i] > 0; }
  // Returns the ground level at x, z for a place asked as plain coordinates:
  // the surveyed grid cell when it covers x, z with a level above -999, else
  // topStandable(). null when neither is known.
  groundAt(x, z) {
    const grid = this.grid;
    if (grid) {
      const cell = this.idx(x, z);
      if (cell >= 0 && grid.y[cell] > -999) return grid.y[cell];
    }
    return this.topStandable(x, z);
  }
  // Returns the highest y a bot can stand at x, z by the same rules as
  // cellAt (open feet and head, solid unharmful ground), scanning down from
  // the sky so a surface wins over a cave; null when the column is not
  // loaded or holds no standable block between y 1 and 319. One block
  // read per step: the window slides down a block.
  topStandable(x, z) {
    let head = this.team.blockAt(x, 320, z) ?? { name: "air" };
    let feet = this.team.blockAt(x, 319, z);
    for (let y = 319; y > 0; y--) {
      const ground = this.team.blockAt(x, y - 1, z);
      if (!ground || !feet) return null;   // the column is not loaded
      if (standable(ground, feet, head)) return y;
      head = feet;
      feet = ground;
    }
    return null;
  }
  // With y given, a cell on another level (a roof or deck next to a door) counts as much farther away: starting a plan
  // on the roof above the bot leaves A* with no way down, and the walk falls back to looking around every time.
  // wide leaves out cells that are not roomy.
  nearestWalkable(x, z, r = 6, y = null, wide = false) {
    x = Math.floor(x); z = Math.floor(z);
    let best = null, bd = Infinity;
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
      if (!this.walkable(x + dx, z + dz)) continue;
      if (wide && !this.roomy(x + dx, z + dz)) continue;
      const dy = y === null ? 0 : Math.abs(this.grid.y[this.idx(x + dx, z + dz)] - Math.floor(y));
      const d = dx * dx + dz * dz + (dy > 1 ? 400 : 0);
      if (d < bd) { bd = d; best = { x: x + dx, z: z + dz }; }
    }
    return best;
  }
  // Returns whether the eight cells around a walkable cell can be walked on
  // too, at most one level up or down: room for a mob wider than a block.
  roomy(x, z) {
    const y = this.grid.y[this.idx(x, z)];
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      if (!this.walkable(x + dx, z + dz)) return false;
      const i = this.idx(x + dx, z + dz);
      if (Math.abs(this.grid.y[i] - y) > 1) return false;
    }
    return true;
  }
  // A* over the grid; returns waypoints [{x,y,z}] or null.
  plan(from, to) {
    if (!this.grid) return null;
    const g = this.grid;
    const s = this.nearestWalkable(from.x, from.z, 6, from.y), t = this.nearestWalkable(to.x, to.z, 6, to.y);
    if (!s || !t) return null;
    const N = g.w * g.h, si = this.idx(s.x, s.z), ti = this.idx(t.x, t.z);
    const gScore = new Float32Array(N).fill(Infinity), came = new Int32Array(N).fill(-1), closed = new Uint8Array(N);
    const heap = [];
    const push = (i, f) => { heap.push([f, i]); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
    const hx = (i) => { const x = i % g.w, z = (i / g.w) | 0; const dx = Math.abs(x - (t.x - g.x1)), dz = Math.abs(z - (t.z - g.z1)); return Math.max(dx, dz) + 0.414 * Math.min(dx, dz); };
    gScore[si] = 0; push(si, hx(si));
    const DIRS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]];
    let found = false, steps = 0;
    while (heap.length) {
      const [, i] = pop();
      if (closed[i]) continue;
      if (i === ti) { found = true; break; }
      closed[i] = 1;
      if (++steps > 400000) break;
      const x = i % g.w, z = (i / g.w) | 0;
      for (const [dx, dz, len] of DIRS) {
        const nx = x + dx, nz = z + dz;
        if (nx < 0 || nz < 0 || nx >= g.w || nz >= g.h) continue;
        const ni = nz * g.w + nx;
        if (closed[ni] || g.cost[ni] <= 0) continue;
        if (Math.abs(g.y[ni] - g.y[i]) > 1) continue;
        // a diagonal step squeezes past both corner cells: they must be open at this same height, or the bot is
        // stopped by whatever stands there (a bench of stairs next to a barrel kept two NPCs stuck thousands of times)
        if (dx && dz) {
          const c1 = z * g.w + nx, c2 = nz * g.w + x;
          if (g.cost[c1] <= 0 || g.cost[c2] <= 0 || g.y[c1] !== g.y[i] || g.y[c2] !== g.y[i]) continue;
        }
        const ng = gScore[i] + len * g.cost[ni];
        if (ng < gScore[ni]) { gScore[ni] = ng; came[ni] = i; push(ni, ng + hx(ni)); }
      }
    }
    if (!found) return null;
    const cells = [];
    for (let i = ti; i !== -1; i = came[i]) cells.push(i);
    cells.reverse();
    const cellList = cells.map((i) => ({ x: i % g.w + g.x1, y: g.y[i], z: ((i / g.w) | 0) + g.z1 }));
    const every = this.team.behaviors.walking.waypointEvery ?? 6;
    const pts = [];
    let lastDir = null;
    cells.forEach((i, k) => {
      const x = i % g.w + g.x1, z = ((i / g.w) | 0) + g.z1;
      const next = cells[k + 1];
      const dir = next !== undefined ? `${(next % g.w) - (i % g.w)},${((next / g.w) | 0) - ((i / g.w) | 0)}` : null;
      if (k === 0 || next === undefined || dir !== lastDir || k % every === 0) pts.push({ x, y: g.y[i], z });
      lastDir = dir;
    });
    return { waypoints: pts, cells: cellList };
  }
  setCost(x, z, cost) { const i = this.idx(x, z); if (i >= 0 && this.grid.cost[i] > 0) this.grid.cost[i] = cost; }
  saveGrid() {
    const g = this.grid;
    if (g) writeJSON(GRID_PATH, { x1: g.x1, x2: g.x2, z1: g.z1, z2: g.z2, w: g.w, h: g.h, y: Array.from(g.y), cost: Array.from(g.cost), at: g.at });
  }
  // Routes to named places are cached (and saved) so every NPC reuses them.
  planNamed(fromKey, from, toKey, to) {
    const key = `${fromKey}->${toKey}`;
    if (this.cache[key]) return this.cache[key];
    const r = this.plan(from, to);
    if (r) { this.cache[key] = r.waypoints; try { writeJSON(ROUTES_PATH, this.cache); } catch {} }
    return r?.waypoints ?? null;
  }
}

module.exports = { Routes };
