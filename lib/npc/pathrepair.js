// Finding out why the NPCs cannot walk to a spot, and helping one that is
// stuck (see ../pathfix.js for what is kept).
const { log, rcon, chatLLM } = require("../core");
const { getContext } = require("../context");

const D = new Proxy({}, { get: (_, key) => getContext()?.[key] });

// how far (blocks) from a spot the tries to reach it begin
const NEAR = 4, FAR = 12;
// how far from the spot its replacement may be: the adviser's look, and
// the mayor's wider one
const REACH = { adviser: 3, mayor: 6 };
// places tried from each side
const TRIES = 5;
// a walk that began farther off than this (blocks) is not walked again
const REPLAY = 32;
// a stuck NPC is put this near (blocks) to where it was going
const HELP_RADIUS = 6;
// so often in five minutes, then it goes home
const MAX_HELPS = 2;

// Returns the cells of the routes' grid from which to walk to target: the
// nearest one NEAR to FAR blocks away on each of its four sides.
function approaches(routes, target) {
  const sides = {};
  for (let dx = -FAR; dx <= FAR; dx++) for (let dz = -FAR; dz <= FAR; dz++) {
    const away = Math.hypot(dx, dz);
    const x = target.x + dx, z = target.z + dz;
    if (away < NEAR || away > FAR || !routes.walkable(x, z)) continue;
    const side = Math.abs(dx) >= Math.abs(dz) ? `x${Math.sign(dx)}`
      : `z${Math.sign(dz)}`;
    if (sides[side]?.away <= away) continue;
    sides[side] = { x, y: routes.grid.y[routes.idx(x, z)], z, away };
  }
  return Object.values(sides).sort((a, b) => a.away - b.away)
    .map(({ x, y, z }) => ({ x, y, z }));
}

const centre = ({ x, y, z }) => ({ x: x + 0.5, y, z: z + 0.5 });
const place = ({ x, y, z }) =>
  `${Math.floor(x)} ${Math.floor(y)} ${Math.floor(z)}`;

const pathRepairMethods = {
  async standOn(cell) {
    const { x, y, z } = centre(cell);
    await rcon(`tp ${this.name} ${x} ${y} ${z}`);
    await this.settle();
  },

  // Returns the places to stand within reach blocks of target, the
  // nearest first.
  besides(target, reach) {
    const spots = [];
    for (let dx = -reach; dx <= reach; dx++) {
      for (let dz = -reach; dz <= reach; dz++) {
        const spot = (dx || dz)
          && this.standableAt(target.x + dx, target.z + dz, target.y);
        if (spot) spots.push({ spot, away: Math.hypot(dx, dz) });
      }
    }
    return spots.sort((a, b) => a.away - b.away).slice(0, TRIES)
      .map(({ spot }) => spot);
  },

  // Looks at the spot the NPCs fail to reach most often: walks to it, and
  // to the places beside it, from each side. What it finds is used by
  // every NPC from then on.
  async fixPath({ mayor = false, adviser = true } = {}) {
    const spot = D.pathFix?.next({ mayor, adviser });
    if (!spot) return "no path problems";
    const { target } = spot;
    // another NPC may fail there meanwhile, from elsewhere
    const walkedFrom = { ...spot.from };
    this.busy = { label: `finding out why we get stuck at ${place(target)}` };
    const reach = mayor ? REACH.mayor : REACH.adviser;
    let found = null;
    const from = D.routes.hasGrid() ? approaches(D.routes, target) : [];
    for (const start of from) {
      if (this.cancel || found) break;
      await this.standOn(start);
      await this.openDoorsToward(target);
      if (await this.tryGoto(centre(target), 1.5, 8000)) {
        found = { start };
        break;
      }
      for (const detour of this.besides(target, reach)) {
        if (this.cancel) break;
        await this.standOn(start);
        if (!(await this.tryGoto(detour, 0.6, 6000))) continue;
        found = { start, detour };
        break;
      }
    }
    // the spot is fine: is the place it was walked from a trap?
    if (found && !found.detour && Math.hypot(walkedFrom.x - target.x,
      walkedFrom.z - target.z) <= REPLAY) {
      await this.standOn(walkedFrom);
      await this.openDoorsToward(target);
      if (!(await this.tryGoto(centre(target), 1.5, 15000))) {
        found.exit = { from: walkedFrom, to: found.start };
        await this.standOn(found.start);
      }
    }
    if (this.cancel) return "cancelled";
    const result = !from.length ? "no street is near it"
      : !found ? "neither it nor a place beside it can be reached"
        : found.detour ? `${place(found.detour)} beside it can be reached`
          : found.exit ? `${place(found.exit.to)} leads to it, but there is no `
            + `way out of ${place(walkedFrom)}`
          : `it can be reached from ${place(found.start)}`;
    const cause = await this.causeOf(spot, walkedFrom, result);
    D.pathFix.settle(spot, { ok: Boolean(found), cause, mayor,
      detour: found?.detour, exit: found?.exit, by: this.name,
      via: found && !found.detour && !found.exit ? found.start
        : undefined });
    const next = found ? "fixed" : mayor
      ? "we hop past it, a person should look" : "the mayor looks next";
    const label = `path at ${place(target)}: ${next} (${cause})`;
    log(this.name, label);
    D.team.addWork({ by: this.name, type: "pathfix", label,
      status: found ? "done" : "failed", x: target.x, z: target.z });
    return label;
  },

  // Returns in one sentence why spot is hard to reach: the model's words,
  // or the plain result when it has none.
  async causeOf({ target, times }, from, result) {
    const { x, y, z } = target;
    const names = [y - 1, y, y + 1].map((level) =>
      D.team.blockAt(x, level, z)?.name ?? "not loaded");
    const facts = `Spot ${place(target)}: ground ${names[0]}, feet `
      + `${names[1]}, head ${names[2]}. ${times.length} failed walks in a `
      + `day, the last from ${place(from)}. Tested now: ${result}.`;
    try {
      const said = await chatLLM(this.cfg.llm, "Minecraft NPCs get stuck on "
        + "their way to a spot. Say in one plain sentence, under 150 "
        + "characters, the likely cause. Use only the facts.", facts,
      { maxTokens: 120, timeoutMs: 60000 });
      const line = String(said ?? "").replace(/\s+/g, " ").trim();
      if (line) return line.slice(0, 200);
    } catch (e) { log(this.name, "path cause failed:", e.message); }
    return result;
  },

  // Puts an NPC that is stuck on the street nearest to where its
  // pathfinder goal is, and notes the spot. Returns false when there is
  // none near, or when it was helped twice in five minutes already.
  async helpAlong(goal, now = Date.now()) {
    const to = goal?.entity?.position ?? goal;
    if (![to?.x, to?.y, to?.z].every(Number.isFinite)) return false;
    const from = this.bot.entity.position.clone();
    D.pathFix?.report({ target: to, from, by: this.name }, now);
    this._helped = (this._helped ?? []).filter((at) => now - at < 300000);
    const cell = this._helped.length < MAX_HELPS && D.routes?.hasGrid()
      && D.routes.nearestWalkable(to.x, to.z, HELP_RADIUS, to.y);
    if (!cell) return false;
    this._helped.push(now);
    this.bot.pathfinder.setGoal(null);
    const y = D.routes.grid.y[D.routes.idx(cell.x, cell.z)];
    await this.standOn({ x: cell.x, y, z: cell.z });
    const label = `got stuck at ${place(from)}, put near ${place(to)}`;
    log(this.name, label);
    D.team.addWork({ by: this.name, type: "rescue", label, status: "done",
      x: cell.x, z: cell.z });
    this._progress = null;
    this._noPathAt = null;
    return true;
  },
};

module.exports = { pathRepairMethods, approaches };
