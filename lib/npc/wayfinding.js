// Wayfinding without a path, and leisure.
// walkRoute prefers the city paths (route grid). When the pathfinder still can't reach a waypoint, reachSmart() looks at
// the surroundings and deduces a way instead of teleporting: stairs/ladders that lead up toward the target, stepping
// stones (nearby standable spots that are closer to the target and reachable), swimming, and as a last resort a
// scaffold climb. What worked is remembered per destination (routes_learned.json) and reused next time; what didn't
// becomes a lesson. leisure() is the NPCs' rest activity: soak in the hot tub, sit in the stadium stands, a deck chair...
const path = require("path");
const { Vec3 } = require("vec3");
const { goals } = require("mineflayer-pathfinder");
const { log, sleep, withTimeout, rcon, readJSON, writeJSON, chatLLM } = require("../core");
const { getContext } = require("../context");
const floorplan = require("../floorplan");
const { refuse } = require("./speech");

const D = new Proxy({}, { get: (_, p) => { const c = getContext(); return c ? c[p] : undefined; } });
const DATA = (f) => path.join(__dirname, "..", "..", f);
const LEARNED = DATA("routes_learned.json");
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const CLIMB = /(_stairs|_slab|ladder|vine|scaffolding|_trapdoor)$/;
const OPEN = /^(air|cave_air|light|short_grass|tall_grass|fern|seagrass|carpet$|.*_carpet|torch|wall_torch|lantern|rail|.*_button|.*_pressure_plate)$/;
const SOLID_GROUND = (b) => b && b.boundingBox === "block" && !/leaves|glass_pane|_fence$|_wall$|iron_bars|_door$|_sign$|_banner$/.test(b.name);
const routeKey = (t, name) => `${name ? name.toLowerCase().trim() + "@" : ""}${Math.round(t.x / 3) * 3},${Math.round(t.z / 3) * 3}`;

// ---------- pure helpers (unit tested) ----------
function ringCandidates(from, target, radii = [5, 8, 11, 14], angles = 12) {
  const out = [];
  for (const r of radii) for (let i = 0; i < angles; i++) {
    const a = (i / angles) * Math.PI * 2;
    out.push({ x: Math.round(from.x + r * Math.cos(a)), z: Math.round(from.z + r * Math.sin(a)) });
  }
  // points along the straight line to the target
  const d = flat(from, target);
  for (const f of [0.33, 0.66]) if (d > 6) out.push({ x: Math.round(from.x + (target.x - from.x) * f), z: Math.round(from.z + (target.z - from.z) * f) });
  const dTarget = flat(from, target);
  const seen = new Set();
  return out.filter((c) => { const k = `${c.x},${c.z}`; if (seen.has(k)) return false; seen.add(k); return flat(c, target) < dTarget - 1.5; })
    .sort((a, b) => flat(a, target) - flat(b, target));
}
function nearestFeatureToward(features, target) {
  return features.slice().sort((a, b) => flat(a, target) - flat(b, target))[0] ?? null;
}

const wayfindingMethods = {
  // --- seeing: what is around me that could get me somewhere ---
  observeArea(center, radius = 10) {
    const bot = this.bot, stairs = [], ladders = [], doors = [], gates = [];
    let water = 0, unloaded = 0;
    const cx = Math.floor(center.x), cy = Math.floor(center.y), cz = Math.floor(center.z);
    for (let x = cx - radius; x <= cx + radius; x++) for (let z = cz - radius; z <= cz + radius; z++) for (let y = cy - 3; y <= cy + 7; y++) {
      const b = bot.blockAt(new Vec3(x, y, z));
      if (!b) { unloaded++; continue; }
      const n = b.name;
      if (n === "water") water++;
      else if (n === "ladder" || n === "vine" || n === "scaffolding") ladders.push({ x, y, z, name: n });
      else if (/_stairs$/.test(n)) stairs.push({ x, y, z, name: n });
      else if (/_door$/.test(n) && !/iron/.test(n)) doors.push({ x, y, z, name: n });
      else if (/_fence_gate$/.test(n)) gates.push({ x, y, z, name: n });
    }
    const text = `stairs ${stairs.length}, ladders ${ladders.length}, doors ${doors.length}, gates ${gates.length}, water ${water}${unloaded ? `, unloaded ${unloaded}` : ""}`;
    return { stairs, ladders, doors, gates, water, unloaded, text };
  },
  // a spot I can stand on: solid below, two open blocks
  standableAt(x, z, yHint) {
    const bot = this.bot;
    for (const y of [yHint, yHint + 1, yHint - 1, yHint + 2, yHint - 2, yHint + 3, yHint - 3]) {
      const g = bot.blockAt(new Vec3(x, y - 1, z)), f = bot.blockAt(new Vec3(x, y, z)), h = bot.blockAt(new Vec3(x, y + 1, z));
      if (SOLID_GROUND(g) && f && h && OPEN.test(f.name) && OPEN.test(h.name)) return { x: x + 0.5, y, z: z + 0.5 };
      if (f && /^(ladder|vine|scaffolding)$/.test(f.name) && h && (OPEN.test(h.name) || h.name === f.name)) return { x: x + 0.5, y, z: z + 0.5 };
    }
    return null;
  },
  // walk to a goal with the pathfinder only (no teleport). true = we got there
  async tryGoto(p, range = 1.5, ms = 10000) {
    const bot = this.bot;
    if (!bot?.entity) return false;
    const goal = new goals.GoalNear(p.x, p.y, p.z, range);
    const ok = await withTimeout(bot.pathfinder.goto(goal), ms).then(() => true).catch(() => false);
    if (!ok) bot.pathfinder.setGoal(null);
    const me = bot.entity.position;
    return flat(me, p) <= range + 0.8 && Math.abs(me.y - p.y) <= 2.5;
  },
  // quick "is there a path" question to the pathfinder, without moving
  previewPath(p, range = 1.5, ms = 1500) {
    try {
      const r = this.bot.pathfinder.getPathTo(this.bot.pathfinder.movements, new goals.GoalNear(p.x, p.y, p.z, range), ms);
      return r?.status ?? "noPath";
    } catch { return "noPath"; }
  },
  learnedRoutes() { return readJSON(LEARNED, { routes: {} }); },
  rememberRoute(target, name, stones, ok) {
    const d = this.learnedRoutes(); const k = routeKey(target, name);
    const r = d.routes[k] ?? { stones: [], uses: 0, fails: 0 };
    if (ok) { r.stones = stones.map((s) => [Math.round(s.x * 2) / 2, Math.round(s.y), Math.round(s.z * 2) / 2]); r.uses++; r.at = new Date().toISOString(); r.by = this.name; }
    else r.fails++;
    d.routes[k] = r; writeJSON(LEARNED, d);
  },

  // --- the deduction: try to reach `target` when the normal walk failed ---
  // A spot that already failed twice in the last half hour is a dead end for now: the look-around takes a minute or
  // two and found nothing those times, so give up at once and let the caller take its fallback.
  async reachSmart(target, opts = {}) {
    const key = `${Math.floor(target.x)},${Math.floor(target.y)},${Math.floor(target.z)}`;
    const { detour, hop, via, fixedAt } = D.pathFix?.at(target) ?? {};
    if (hop) return false;
    const exit = this.bot?.entity
      && D.pathFix?.wayOut(this.bot.entity.position);
    if (exit) {
      await this.standOn(exit);
      if (!detour && await this.tryGoto(target, 1.5, 15000)) return true;
    }
    // the cell a walk to this spot succeeded from, as a stepping stone
    if (via && !this.cancel && this.bot?.entity) {
      const stone = { x: via.x + 0.5, y: via.y, z: via.z + 0.5 };
      await this.openDoorsToward(stone);
      if (await this.tryGoto(stone, 1.2, 15000) && !this.cancel) {
        await this.openDoorsToward(target);
        if (await this.tryGoto(target, 1.5, 15000)) return true;
      }
    }
    if (detour) {
      if (await this.tryGoto({ x: detour.x + 0.5, y: detour.y,
        z: detour.z + 0.5 }, 1.2, 15000)) {
        // beside the target is enough only on the way to somewhere else
        return Boolean(opts.passing) || this.tryGoto(target, 1.5, 15000);
      }
      if (this.cancel || !this.bot?.entity) return false;
      // the detour is no good any more: the spot is looked at again
      D.pathFix.report({ target, from: this.bot.entity.position,
        by: this.name });
    }
    this._deadEnds ??= new Map();
    const dead = this._deadEnds.get(key);
    if (dead && dead.n >= 2 && !(fixedAt > dead.at)
      && Date.now() - dead.at < 30 * 60000) return false;
    const from = this.bot?.entity?.position.clone();
    const ok = await this.reachSmartInner(target, opts);
    if (!ok && from && !this.cancel && !detour) {
      D.pathFix?.report({ target, from, by: this.name });
    }
    if (ok) { D.lessons?.outcome("walk", true); this._deadEnds.delete(key); return ok; }
    const n = dead && Date.now() - dead.at < 30 * 60000 ? dead.n + 1 : 1;
    if (n === 1) log(this.name, `no way to ${key} from ${this.bot?.entity?.position.floored() ?? "?"}; asked by ${new Error().stack.split("\n").slice(2, 5).map((l) => l.trim().replace(/^at /, "").replace(/\(.*\/(lib|bots)/, "($1")).join(" < ")}`);
    this._deadEnds.set(key, { n, at: Date.now() });
    return ok;
  },
  async reachSmartInner(target, opts = {}) {
    const bot = this.bot; if (!bot?.entity) return false;
    const name = opts.name ?? "";
    const start = bot.entity.position.clone();
    const arrived = () => flat(bot.entity.position, target) <= 2 && Math.abs(bot.entity.position.y - target.y) <= 2.5;
    if (arrived()) return true;
    // 0. a route we learned before for this destination
    const learned = this.learnedRoutes().routes[routeKey(target, name)];
    if (learned?.stones?.length) {
      let good = true;
      for (const [x, y, z] of learned.stones) { if (this.cancel || !(await this.tryGoto({ x, y, z }, 1.2, 9000))) { good = false; break; } }
      if (good && (await this.tryGoto(target, 1.5, 10000))) { log(this.name, `reached ${name || "the spot"} along a route I learned before`); this.rememberRoute(target, name, learned.stones.map(([x, y, z]) => ({ x, y, z })), true); return true; }
    }
    // 0b. inside a building we mapped: walk its floor plan (door -> stair bottom -> stair top -> ... -> target)
    const plan = floorplan.containing(target);
    if (plan) {
      const wps = floorplan.routeWaypoints(plan, bot.entity.position, target);
      if (wps?.length) {
        let good = true;
        for (const w of wps) { if (this.cancel || !(await this.tryGoto({ x: w.x + 0.5, y: w.y, z: w.z + 0.5 }, 1.2, 12000))) { good = false; break; } }
        if (good && (await this.tryGoto(target, 1.5, 10000))) { log(this.name, `reached ${name || "the spot"} with the floor plan of ${plan.name} (${wps.length} waypoints)`); return true; }
      }
    }
    const stones = [];
    for (let round = 0; round < 3 && !this.cancel; round++) {
      const me = bot.entity.position;
      const obs = this.observeArea(me, 10);
      log(this.name, `no path to ${name || `${target.x.toFixed(0)} ${target.y.toFixed(0)} ${target.z.toFixed(0)}`} - looking around (${obs.text})`);
      const dy = target.y - me.y;
      // A. something to climb that leads toward the target
      if (Math.abs(dy) >= 2) {
        const feats = [...obs.stairs, ...obs.ladders].filter((f) => (dy > 0 ? f.y >= me.y - 1 && f.y <= target.y : f.y <= me.y + 1 && f.y >= target.y - 1));
        const f = nearestFeatureToward(feats, target);
        if (f) {
          const base = this.standableAt(f.x, f.z, f.y) ?? this.standableAt(f.x, f.z, f.y + 1);
          if (base && (await this.tryGoto(base, 1.2, 9000))) {
            stones.push(base);
            if (await this.tryGoto(target, 1.5, 12000)) { this.rememberRoute(target, name, stones, true); log(this.name, `got up via the ${f.name.replace(/_/g, " ")} at ${f.x} ${f.y} ${f.z}`); return true; }
          }
        }
      }
      // B. stepping stones: nearby standable spots that are closer to the target and reachable
      const cands = ringCandidates(me, target).map((c) => this.standableAt(c.x, c.z, Math.floor(me.y))).filter(Boolean);
      let moved = false;
      for (const c of cands.slice(0, 10)) {
        if (this.cancel) return false;
        const st = this.previewPath(c, 1.2, 1200);
        if (st !== "success" && st !== "partial") continue;
        if (!(await this.tryGoto(c, 1.2, 8000))) continue;
        stones.push(c); moved = true;
        if (await this.tryGoto(target, 1.5, 12000)) { this.rememberRoute(target, name, stones, true); log(this.name, `found a way to ${name || "the spot"} by stepping via ${stones.map((s) => `${s.x.toFixed(0)} ${s.y} ${s.z.toFixed(0)}`).join(" > ")}`); return true; }
        break;
      }
      if (arrived()) { this.rememberRoute(target, name, stones, true); return true; }
      // C. last round: creative scaffold climb when the target is clearly above/below and we can build
      if (round === 2 && Math.abs(dy) >= 3 && this.climbScaffold && opts.allowScaffold !== false) {
        const ok = await this.climbScaffold(Math.floor(target.x), Math.floor(target.z), Math.floor(target.y)).catch(() => false);
        if (ok && (await this.tryGoto(target, 1.5, 8000))) { this.dropScaffold?.().catch(() => {}); log(this.name, `climbed a scaffold to reach ${name || "the spot"}`); return true; }
        this.dropScaffold?.().catch(() => {});
      }
      if (!moved) break;
    }
    // D. ask the model once for an idea (free models only): it sees the same observation
    if (!this.cfg.paid && this.cfg.llm && Date.now() - (this._wayHintAt ?? 0) > 120000) {
      this._wayHintAt = Date.now();
      try {
        const me = bot.entity.position, obs = this.observeArea(me, 12);
        const feats = [...obs.stairs, ...obs.ladders].slice(0, 12).map((f) => `${f.name} at ${f.x} ${f.y} ${f.z}`).join("; ");
        const ans = await chatLLM(this.cfg.llm, "You help a Minecraft NPC that cannot find a walking path. Answer with ONE line: 'GO x y z' (a standable block to walk to first), 'SWIM', or 'GIVE UP'. Nothing else.",
          `I am at ${me.x.toFixed(0)} ${me.y.toFixed(0)} ${me.z.toFixed(0)}, target ${target.x.toFixed(0)} ${target.y.toFixed(0)} ${target.z.toFixed(0)} (${name || "unnamed"}). Around me: ${obs.text}. Climbable: ${feats || "none"}.`, { maxTokens: 30 });
        const m = String(ans ?? "").match(/GO\s+(-?\d+)\s+(-?\d+)\s+(-?\d+)/i);
        if (m) { const p = this.standableAt(+m[1], +m[3], +m[2]); if (p && (await this.tryGoto(p, 1.2, 9000)) && (await this.tryGoto(target, 1.5, 12000))) { stones.push(p); this.rememberRoute(target, name, stones, true); log(this.name, `reached ${name || "the spot"} with a hint from my model`); return true; } }
      } catch (e) { log(this.name, "wayfinding hint failed:", e.message); }
    }
    this.rememberRoute(target, name, stones, false);
    D.lessons?.learn({ npc: this, type: "walk", label: `reach ${name || "a spot"} at ${target.x.toFixed(0)} ${target.y.toFixed(0)} ${target.z.toFixed(0)}`, reason: `no path from ${start.x.toFixed(0)} ${start.y.toFixed(0)} ${start.z.toFixed(0)}, looked around and found nothing` }).catch(() => {});
    return false;
  },

  // --- floor plans: map the inside of a building so the team knows its floors, stairs and what's broken ---
  blockName(x, y, z) {
    const b = D.team.blockAt(x, y, z);
    if (!b) return null;
    const p = b.getProperties?.() ?? {};
    const keep = ["facing", "half", "type", "open"].filter((k) => p[k] !== undefined);
    return b.name + (keep.length ? `[${keep.map((k) => `${k}=${p[k]}`).join(",")}]` : "");
  },
  async mapInside(text = "") {
    const m = String(text).match(/^(.*?)(?:\s+(\d{1,2}))?$/);
    const radius = Math.min(40, Math.max(8, Number(m?.[2]) || 24));
    const found = D.findPlace(m?.[1] || text);
    if (!found) {
      return refuse(this, `I don't know where "${text}" is - tell me the `
        + "building's name or stand at its door and say \"remember <name>\".");
    }
    const [name, at] = found;
    const place = { ...at, y: this.placeLevel(at) };
    this.busy = { label: `mapping the inside of ${name}` };
    await this.walkRoute({ x: place.x + 0.5, y: place.y, z: place.z + 0.5 }, { label: name, noPaths: true }).catch(() => {});
    let missing = 0;
    const get = (x, y, z) => { const n = this.blockName(x, y, z); if (n === null) missing++; return n ?? "air"; };
    const box = floorplan.footprint(get, { x1: place.x - radius, x2: place.x + radius, z1: place.z - radius, z2: place.z + radius, y1: place.y - 2, y2: place.y + 26 }, place);
    missing = 0;
    const plan = floorplan.analyze(get, box, { entrances: [place] });
    if (missing > 2000) {
      return refuse(this, `I could only see part of ${name} from here `
        + `(${missing} blocks not loaded), so I didn't save the plan.`);
    }
    floorplan.save(name, plan, { place: name });
    const text2 = floorplan.summary(plan, name);
    log(this.name, `floor plan: ${text2}`);
    await this.say(text2.length > 480 ? text2.slice(0, 477) + "..." : text2);
    return `${plan.floors.length} floors, ${plan.problems.length} problems`;
  },

  // --- leisure: a rest at one of the configured spots ---
  leisureSpots() {
    return [...(D.behaviors.leisure?.spots ?? []),
      ...(D.mounts?.spots() ?? []),
      { name: "cats", aliases: ["a cat", "kitten", "kitty"], cats: true }];
  },
  pickLeisure(text = "") {
    const spots = this.leisureSpots(); if (!spots.length) return null;
    const t = String(text).toLowerCase().replace(/\bcat\b/, "cats");
    // the longest name that fits ("sea boat" before "boat"), free ones first
    const fits = (spot) => Math.max(0, ...[spot.name, ...(spot.aliases ?? [])]
      .filter((name) => name && t.includes(String(name).toLowerCase()))
      .map((name) => name.length));
    const named = spots.filter(fits).sort((a, b) => fits(b) - fits(a)
      || (a.taken ? 1 : 0) - (b.taken ? 1 : 0))[0];
    if (named) return named;
    const me = this.bot.entity.position;
    const free = spots.filter(({ taken }) => !taken);
    const places = free.filter(({ cats }) => !cats);
    const near = places.filter((s) => flat(s, me) < 220);
    const pool = [...(near.length ? near : places),
      ...free.filter(({ cats }) => cats)];
    return pool[Math.floor(Math.random() * pool.length)];
  },
  async leisure(t = {}) {
    const spot = this.pickLeisure(t.text || t.message || "");
    if (!spot) return this.say("I don't know a good place to relax yet.");
    if (spot.mount) return this.rideOut(spot);
    if (spot.cats) return this.befriendCat();
    const bot = this.bot, minutes = t.minutes ?? D.behaviors.leisure?.minutes ?? 2;
    this.playing = true; this.busy = { label: `relaxing: ${spot.name}` };
    let ok = false;
    try {
      await this.say(spot.announce ?? `I'm off to relax at the ${spot.name}.`);
      const target = { x: spot.x + 0.5, y: spot.y, z: spot.z + 0.5 };
      await this.walkRoute(target, { label: spot.name, noPaths: true });
      if (this.cancel) return "cancelled";
      ok = flat(bot.entity.position, target) <= 2.5 && Math.abs(bot.entity.position.y - target.y) <= 2.5;
      if (!ok) ok = await this.reachSmart(target, { name: spot.name });
      if (!ok) { await this.say(`Hmm, I couldn't get to the ${spot.name} this time.`); return "leisure failed"; }
      if (spot.enter) { await this.tryGoto({ x: spot.enter.x, y: spot.enter.y, z: spot.enter.z }, 0.8, 8000); }
      bot.pathfinder.setGoal(null);
      const lines = spot.lines?.length ? spot.lines : ["Ahh, this is nice."];
      await this.say(lines[Math.floor(Math.random() * lines.length)]);
      const until = Date.now() + minutes * 60000; let i = 0;
      while (Date.now() < until && !this.cancel) {
        if (spot.look) await bot.lookAt(new Vec3(spot.look.x, spot.look.y, spot.look.z), false).catch(() => {});
        else await bot.look(bot.entity.yaw + (Math.random() - 0.5) * 1.2, (Math.random() - 0.5) * 0.4, false).catch(() => {});
        if (spot.kind === "sit" || spot.kind === "soak") bot.setControlState("sneak", i % 4 !== 3);
        if (spot.kind === "stroll" && i % 3 === 0) { const p = bot.entity.position; await this.tryGoto({ x: p.x + (Math.random() - 0.5) * 6, y: p.y, z: p.z + (Math.random() - 0.5) * 6 }, 1, 5000); }
        if (i > 0 && i % 8 === 0 && lines.length > 1) await this.say(lines[Math.floor(Math.random() * lines.length)]);
        await sleep(3500); i++;
      }
      bot.setControlState("sneak", false);
      await this.say(spot.leave ?? "That was lovely. Back to it!");
      if (spot.exit) await this.tryGoto({ x: spot.exit.x, y: spot.exit.y, z: spot.exit.z }, 1, 8000);
      return "relaxed";
    } finally {
      bot.setControlState("sneak", false); this.playing = false; this.busy = null;
      D.team?.addWork({ by: this.name, type: "leisure", label: `${ok ? "relaxed at" : "could not reach"} the ${spot.name}`, status: ok ? "done" : "blocked", x: spot.x, z: spot.z });
    }
  },
};

module.exports = { wayfindingMethods, ringCandidates, nearestFeatureToward, routeKey };
