// The mayor's land office: a bot gets its plot here before it designs a
// building, so the design fits the plot and no two bots use the same land.
// config/behaviors.json "land": city has the areas to build in. A plot is a
// claim in state.json with "reserved" set until its build starts.
// districts has the areas outside the walls that the mayor may add when
// requests were refused for lack of land (lib/npc/expansion.js). state.json
// "land" has the names of the districts added and the refusals since the
// mayor last decided.
const { SITE_CLEAR, OPEN_GROUND } = require("./ground");

const TOP = 110, BOTTOM = 55; // where the ground is looked for
const GAP = 2; // free blocks between a plot and what is there
const GATE_GAP = 6; // and before a city gate
const LARGEST = 41;
// the plot for a request without a size
// (and what a district is judged by)
const USEFUL = { want: 15, least: 5 };

// what only makes sense where it was asked for
const FIXED = new RegExp("\\b(stairs?|steps|walkway|ramp|bridge|railings?"
  + "|path|connect\\w*)\\b", "i");
const SLENDER = /\b(rod|post|pillar|column|lamp|statue|golem)\b(?!.*\bfarm)/i;

// Returns the sides, in blocks, of the square plot text asks for: want is
// the best and least the smallest that will do.
function plotSize(text) {
  const [, width, depth] = text.match(/(\d+)\s*[x\u00d7]\s*(\d+)/i) ?? [];
  if (width) {
    const want = Math.min(LARGEST, Math.max(1, width, depth));
    return { want, least: Math.min(want, 5) };
  }
  return SLENDER.test(text) ? { want: 5, least: 3 } : USEFUL;
}

// Returns the { x, z } text names ("at 60 -40", "at 60 69 -40"), or null.
function spotIn(text) {
  const [, x, y, z] = text.match(
    /\bat \(?(-?\d+),? (-?\d+)(?:,? (-?\d+))?/) ?? [];
  if (x === undefined) return null;
  const hasHeight = z !== undefined && y >= BOTTOM && y <= TOP;
  return { x: Number(x), z: Number(hasHeight ? z : y) };
}

// Returns whether text asks for something that belongs at its own spot.
const isFixed = (text) => FIXED.test(text.split(/\bwith\b/i)[0]);

const overlaps = (plot, box) => plot.x1 <= box.x2 && plot.x2 >= box.x1
  && plot.z1 <= box.z2 && plot.z2 >= box.z1;
const widened = ({ x1, x2, z1, z2 }, by) =>
  ({ x1: x1 - by, x2: x2 + by, z1: z1 - by, z2: z2 + by });

// Reads the ground of area. Returns { area, tops, sides, unseen }: tops[i]
// is the height of column i's ground, null when nothing may stand there,
// sides[i] the side of the largest square of such ground with its
// north-west corner there, unseen whether no bot sees a part of the area.
// Lets the other bots go on between two rows. area.ground names blocks
// that count as ground in this area only.
async function survey(blockAt, area) {
  const width = area.x2 - area.x1 + 1, depth = area.z2 - area.z1 + 1;
  const tops = new Array(width * depth).fill(null);
  let unseen = false;
  const extra = new Set(area.ground);
  for (let dx = 0; dx < width; dx++) {
    for (let dz = 0; dz < depth; dz++) {
      for (let y = TOP; y >= BOTTOM; y--) {
        const block = blockAt(area.x1 + dx, y, area.z1 + dz);
        if (!block) { unseen = true; break; }
        if (block.name !== "water" && SITE_CLEAR(block.name)) continue;
        // polished andesite is the streets
        if (extra.has(block.name) || (OPEN_GROUND.has(block.name)
          && block.name !== "polished_andesite")) {
          tops[dx * depth + dz] = y;
        }
        break;
      }
    }
    await new Promise(setImmediate);
  }
  const sides = new Array(width * depth).fill(0);
  for (let i = sides.length - 1; i >= 0; i--) {
    if (tops[i] === null) continue;
    const edge = i >= (width - 1) * depth || i % depth === depth - 1;
    sides[i] = 1 + (edge ? 0
      : Math.min(sides[i + 1], sides[i + depth], sides[i + depth + 1]));
  }
  return { area, tops, sides, unseen };
}

class LandOffice {
  // town has team, state, saveState, behaviors and playerBuilds.
  constructor(town) {
    this.town = town;
    const { state } = town;
    this.deciding = false; // whether the mayor was asked for a decision
    this.last = new Map(); // each bot's last refusal, see answerTo()
    state.land ??= { districts: [], refusals: [] };
    // a design does not go on after a restart
    state.claims = state.claims.filter((claim) => !claim.reserved);
  }

  // Returns the districts of the settings that the mayor added, or with
  // added false those still to add.
  districts(added = true) {
    const { state, behaviors } = this.town;
    return behaviors.land.districts.filter(({ name }) =>
      state.land.districts.includes(name) === added);
  }

  areas() {
    return [...this.town.behaviors.land.city, ...this.districts()];
  }

  // Returns the boxes no plot may touch: every claim, the pens, the
  // ground before the gates and what the players built.
  taken() {
    const { state, behaviors, playerBuilds } = this.town;
    const gates = (behaviors.gates ?? []).flatMap(({ opening }) =>
      opening.map(([x, , z]) => ({ x1: x, x2: x, z1: z, z2: z })));
    const builds = playerBuilds.data.notes.map(({ x, z, size }) =>
      widened({ x1: x, x2: x, z1: z, z2: z },
        Math.ceil(Math.max(size.w, size.d) / 2)));
    return [
      ...[...state.claims, ...(behaviors.animalPens?.pens ?? []), ...builds]
        .map((box) => widened(box, GAP)),
      ...gates.map((box) => widened(box, GATE_GAP))];
  }

  // Reserves the largest free plot of want to least blocks a side for by,
  // the one nearest to near, at most radius away. Returns { plot, unseen }:
  // plot is the claim ({ x1, x2, z1, z2, y, size }, y the first layer above
  // its ground), or null when there is none; unseen has the areas, as far
  // as radius reaches, that no bot sees all of.
  async reserve({ by, what, near, want, least, radius = Infinity }) {
    const surveys = [];
    for (const area of this.areas()) {
      const part = { ...area, x1: Math.max(area.x1, near.x - radius),
        x2: Math.min(area.x2, near.x + radius),
        z1: Math.max(area.z1, near.z - radius),
        z2: Math.min(area.z2, near.z + radius) };
      if (part.x1 > part.x2 || part.z1 > part.z2) continue;
      surveys.push(await this.survey(part));
    }
    // no other bot can take the plot from here on: nothing below waits
    const found = this.largest(surveys, near, { want, least });
    const unseen = surveys.filter((seen) => seen.unseen)
      .map(({ area }) => area);
    if (!found) return { plot: null, unseen };
    const plot = { by, style: `plot for ${what}`, reserved: true, ...found };
    this.town.state.claims.push(plot);
    this.town.saveState();
    return { plot, unseen };
  }

  survey(area) {
    return survey((x, y, z) => this.town.team.blockAt(x, y, z), area);
  }

  // Returns the largest free plot of want to least blocks a side in
  // surveys, the nearest to near of that size, or null.
  largest(surveys, near, { want, least }) {
    const taken = this.taken();
    for (let size = want; size >= least; size--) {
      const found = this.nearest(surveys, size, near, taken);
      if (found) return found;
    }
    return null;
  }

  // Notes that by got no plot for what. Returns whether it is time for the
  // mayor to decide on more land.
  refused(by, what) {
    this.last.set(by, { at: Date.now(), answer: "waiting" });
    const { state, saveState, behaviors } = this.town;
    state.land.refusals.push({ by, what, at: new Date().toISOString() });
    saveState();
    return !this.deciding
      && state.land.refusals.length >= behaviors.land.refusals;
  }

  // Returns what the mayor said to by's last refusal: "waiting" for the
  // decision, "opened" or "declined"; null when by was not refused since
  // the time since, in ms.
  answerTo(by, since) {
    const refusal = this.last.get(by);
    return refusal?.at >= since ? refusal.answer : null;
  }

  // Returns the districts the mayor can add, as { name, what, largest }:
  // the side of the largest free plot (USEFUL), null when none is in sight
  // but a part of the district is not. One without such a plot is left out.
  async offers() {
    const offers = [];
    for (const district of this.districts(false)) {
      const seen = await this.survey(district);
      const plot = this.largest([seen], { x: district.x1, z: district.z1 },
        USEFUL);
      if (!plot && !seen.unseen) continue;
      offers.push({ name: district.name, what: district.what,
        largest: plot?.size ?? null });
    }
    return offers;
  }

  // Keeps the mayor's decision: adds the district called name, or none
  // when that is null. The refusals count from zero again.
  decide(name) {
    const { state, saveState } = this.town;
    if (name) state.land.districts.push(name);
    state.land.refusals = [];
    for (const refusal of this.last.values()) {
      if (refusal.answer === "waiting") {
        refusal.answer = name ? "opened" : "declined";
      }
    }
    saveState();
  }

  // Returns the free plot of size nearest to near, or null. It has a free
  // block around it, and its ground is at most one block uneven.
  nearest(surveys, size, near, taken) {
    let best = null, bestDistance = Infinity;
    for (const { area, tops, sides } of surveys) {
      const depth = area.z2 - area.z1 + 1;
      sides.forEach((side, i) => {
        if (side < size + 2) return;
        const x1 = area.x1 + Math.floor(i / depth) + 1;
        const z1 = area.z1 + (i % depth) + 1;
        const distance = Math.hypot(x1 + size / 2 - near.x,
          z1 + size / 2 - near.z);
        if (distance >= bestDistance) return;
        const plot = { x1, x2: x1 + size - 1, z1, z2: z1 + size - 1, size };
        if (taken.some((box) => overlaps(plot, box))) return;
        let low = Infinity, high = -Infinity;
        for (let dx = 0; dx < size + 2; dx++) {
          for (let dz = 0; dz < size + 2; dz++) {
            const top = tops[i + dx * depth + dz];
            low = Math.min(low, top);
            high = Math.max(high, top);
          }
        }
        if (high - low > 1) return;
        best = { ...plot, y: high + 1 };
        bestDistance = distance;
      });
    }
    return best;
  }

  // Gives plot back, or makes way for the claim of the build on it.
  release(plot) {
    const { state, saveState } = this.town;
    state.claims = state.claims.filter((claim) => claim !== plot);
    saveState();
  }
}

module.exports = { LandOffice, plotSize, spotIn, isFixed };
