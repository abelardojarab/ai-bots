// Spots the NPCs could not walk to, and what was done about each. The
// adviser looks at one at a time (fixPath() in npc/pathrepair.js); what it
// cannot solve the mayor tries at its review. Then every NPC goes to the
// reachable place beside the spot, or hops to it when there is none.
const path = require("path");
const { readJSON, writeJSON } = require("./core");

const FILE = path.join(__dirname, "..", "pathfixes.json");
const DAY_MS = 24 * 3600 * 1000;
// failures within a day that make a spot worth a look
const WORTH = 2;
// how many spots are kept, the last failed first
const KEEP = 200;
// a spot that keeps failing after this many fixes is hopped to
const MAX_FIXES = 2;
// after this long a given up spot is tried again (someone may have
// repaired it), and a fix has held, so that its count starts anew
const RETRY_MS = 3 * DAY_MS;

const cellOf = ({ x, y, z }) =>
  ({ x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) });
const keyOf = (pos) => Object.values(cellOf(pos)).join(",");

class PathFix {
  // store: { load(), save(data) } (replaced in tests)
  constructor(store = { load: () => readJSON(FILE, {}),
    save: (data) => writeJSON(FILE, data) }) {
    this.store = store;
    this.spots = store.load().spots ?? {};
  }
  save() {
    const last = Object.entries(this.spots)
      .sort(([, a], [, b]) =>
        (b.times.at(-1) ?? 0) - (a.times.at(-1) ?? 0));
    this.spots = Object.fromEntries(last.slice(0, KEEP));
    this.store.save({ spots: this.spots });
  }

  // An NPC (by) at from found no way to target.
  report({ target, from, by }, now = Date.now()) {
    const spot = (this.spots[keyOf(target)] ??= { target: cellOf(target),
      state: "open", fixes: 0, times: [] });
    this.retry(spot, now);
    spot.from = cellOf(from);
    spot.by = by;
    spot.times = [...spot.times, now].filter((at) => now - at < DAY_MS);
    if (spot.state === "fixed") {
      delete spot.detour;
      delete spot.exit;
      delete spot.via;
      if (now - spot.settledAt > RETRY_MS) spot.fixes = 0;
      spot.state = spot.fixes < MAX_FIXES ? "open" : "hop";
      spot.settledAt = now;
    }
    this.save();
  }

  // Opens a given up spot again when it is time.
  retry(spot, now) {
    if (spot.state !== "hop" || now - (spot.settledAt ?? 0) <= RETRY_MS) {
      return;
    }
    Object.assign(spot, { state: "open", fixes: 0, times: [] });
  }

  // Returns the spot to look at next, the one that failed most often, or
  // null. For the mayor: one the adviser could not solve, or any one
  // when there is no adviser.
  next({ mayor = false, adviser = true } = {}, now = Date.now()) {
    const wanted = !mayor ? ["open"] : adviser ? ["mayor"]
      : ["mayor", "open"];
    const recent = (spot) =>
      spot.times.filter((at) => now - at < DAY_MS).length;
    return Object.values(this.spots)
      .filter((spot) => wanted.includes(spot.state)
        && recent(spot) >= WORTH)
      .sort((a, b) => recent(b) - recent(a))[0] ?? null;
  }

  // Notes what by found out about spot: its cause, and the reachable place
  // (detour) to use in its stead, or the street (exit.to) to get to from a
  // place that is a trap (exit.from), or the cell (via) a walk to it
  // succeeded from; ok without any means that the way is open again.
  // Not ok: the mayor is next, and after it NPCs hop.
  settle(spot, { ok, cause, detour, exit, via, by, mayor = false },
    now = Date.now()) {
    spot.state = ok ? "fixed" : mayor ? "hop" : "mayor";
    spot.cause = cause;
    spot.solvedBy = by;
    spot.settledAt = now;
    if (ok) spot.fixes++;
    if (detour) spot.detour = cellOf(detour);
    if (exit) spot.exit = { from: cellOf(exit.from), to: cellOf(exit.to) };
    if (via) spot.via = cellOf(via);
    // failures from before the fix say nothing about it
    if (ok) spot.times = spot.times.slice(-1);
    this.save();
  }

  // Returns what an NPC does on its way to pos: { hop: true }, or with
  // fixedAt since when it can be reached, by detour or via if there is
  // one; or {}.
  at(pos, now = Date.now()) {
    const spot = this.spots[keyOf(pos)];
    if (!spot) return {};
    this.retry(spot, now);
    if (spot.state === "hop") return { hop: true };
    if (spot.state !== "fixed") return {};
    return { fixedAt: spot.settledAt,
      ...(spot.detour ? { detour: spot.detour } : {}),
      ...(spot.via ? { via: spot.via } : {}) };
  }

  // Returns the street to get to from pos when that is a known trap (or
  // beside one), else null.
  wayOut(pos) {
    const here = cellOf(pos);
    return Object.values(this.spots).find(({ exit }) => exit
      && ["x", "y", "z"].every((axis) =>
        Math.abs(exit.from[axis] - here[axis]) <= 1))?.exit.to ?? null;
  }

  // Returns the spots NPCs hop to, for a person to look at.
  unsolved(now = Date.now()) {
    const spots = Object.values(this.spots);
    for (const spot of spots) this.retry(spot, now);
    return spots.filter(({ state }) => state === "hop")
      .map(({ target: { x, y, z }, cause }) => `${x} ${y} ${z}: ${cause}`);
  }
}

module.exports = { PathFix, keyOf, WORTH, MAX_FIXES, KEEP, RETRY_MS };
