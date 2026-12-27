// Subsystem module for NPC behaviors
const path = require("path");
const { Vec3 } = require("vec3");
const { goals, Movements } = require("mineflayer-pathfinder");
const { log, sleep, withTimeout, rcon, locate, chatLLM, webSearch, webFetch,
  readJSON, updateJSON } = require("../core");
const { viewOf, areaReport, dir } = require("../perception");
const crafting = require("../crafting");
const store = require("../storehouse");
const { getContext } = require("../context");
const { blockIs } = require("../blockview");
const floorplan = require("../floorplan");
const travel = require("../travel");
const mineline = require("../mineline");
const { inDeepZone } = require("../deepzones");
const gates = require("../gates");
const { refuse } = require("./speech");

const DATA = (f) => path.join(__dirname, "..", "..", f);
const titleCase = (s) => String(s).replace(/\b[a-z]/g, (c) => c.toUpperCase());
const pretty = (s) => String(s ?? "").replace(/^minecraft:/, "").replace(/_/g, " ");
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// Dynamic proxy for context backward-compatibility
const D = new Proxy({}, {
  get: (_, prop) => {
    const c = getContext();
    return c ? c[prop] : undefined;
  },
  set: (_, prop, val) => {
    const c = getContext();
    if (c) c[prop] = val;
    return true;
  }
});


// Goes to target on foot (this: the NPC; walkRoute() is its one caller,
// and counts the walk), or by the wall railway when lib/travel.js says the
// train is faster with the speeds learned so far (never while the minecart
// chase runs), and times the trip so the speeds keep up: a walk that takes
// far longer than expected is logged and slows the learned walking speed,
// so slow walks tip later long trips to the train. The train is skipped
// when the bot does not get up to the station's stop, or when the chase
// began while it walked there. After a ride, also one that failed, the
// cart goes into the station's chest. Returns "cancelled" on cancel, otherwise
// what the walk returned, with " (train first)" after a ride on it. To or
// from the mine it takes the mine's train first (rideMineLine()), but not
// when it leads opts.player there: a cart has one seat.
async function travelTo(target, opts = {}) {
  const mineRide = mineline.planRide(D.behaviors.mineLine,
    this.bot.entity.position, target);
  if (mineRide && !opts.player) await this.rideMineLine(mineRide, opts);
  if (this.cancel) return "cancelled";
  const stations = D.carts?.stations?.() ?? [];
  const file = DATA("travel.json");
  const how = D.carts?.active ? { mode: "walk" }
    : travel.plan(this.bot.entity.position, target, stations,
      readJSON(file, {}));
  const learn = (mode, blocks, started, estimate) => updateJSON(file, {},
    (history) => {
      const secs = (Date.now() - started) / 1000;
      const recorded = travel.record(history, mode, blocks, secs, estimate);
      Object.assign(history, recorded.history);
      return recorded.wasted;
    });
  let rode = false;
  if (how.mode === "train") {
    const [stopX, stopY, stopZ] = how.board.stop[0];
    const stop = { x: stopX + 0.5, y: stopY, z: stopZ + 0.5 };
    await this.walkRouteInner(stop, opts);
    if (this.cancel) return "cancelled";
    const at = this.bot.entity.position;
    // the minecart chase may have begun on the way: then it walks
    const chase = Boolean(D.carts?.active);
    if (!chase && travel.distance(at, stop) <= 6
      && Math.abs(at.y - stop.y) <= 2) {
      const started = Date.now(), rideMs = how.rideSecs * 3000 + 60000;
      log(this.name, `taking the train ${how.board.name} > `
        + `${how.alight.name} (about ${Math.round(how.secs)} s door to door)`);
      try {
        rode = await D.carts.ride(this, how.board, how.alight, how.stops,
          rideMs);
      } finally {
        // a cart left on the track stops the next train
        const here = this.bot.entity?.position;
        const near = here && D.carts.nearestStation(here);
        await D.carts.putAway(this.name, rode ? how.alight
          : near ?? how.board);
      }
      if (this.cancel) return "cancelled";
      if (rode) await learn("train", how.trackBlocks, started, 0);
      else log(this.name, "the train did not get me there: walking the rest");
    } else if (!chase) {
      log(this.name, `could not get to ${how.board.name}: walking instead`);
    }
  }
  const from = this.bot.entity.position.clone(), started = Date.now();
  const result = await this.walkRouteInner(target, opts);
  const blocks = travel.distance(this.bot.entity.position, from);
  if (/^walked/.test(String(result)) && blocks >= 16) {
    const expected = blocks / travel.speed(readJSON(file, {}), "walk");
    const wasted = await learn("walk", blocks, started, expected);
    if (wasted) {
      const took = Math.round((Date.now() - started) / 1000);
      log(this.name, `that walk took ${took} s, over twice the `
        + `${Math.round(expected)} s expected: the train will look better`
        + " next time");
    }
  }
  return rode && result !== "cancelled" ? `${result} (train first)`
    : result;
}

const GATE = /_fence_gate$/;
// blocks from the middle of a gate or door: clear of it, and too far to
// be on the way
const GATE_CLEAR = 1.6, GATE_FAR = 3;
const DOOR_FAR = 8;   // openDoorsToward() opens one from further away
const GATE_ASIDE = 0.6;   // the way through leads this near its middle
// Returns whether an NPC opens a block of this name by hand on its way.
const opensByHand = (name) => GATE.test(name)
  || (/_door$/.test(name) && name !== "iron_door");
// Returns the command that shuts the gate or door block at a position.
// Shutting one half of a door shuts the other.
function closeGate({ x, y, z }, gate) {
  const { name } = gate;
  const state = Object.entries({ ...gate.getProperties(), open: false })
    .map(([key, value]) => `${key}=${value}`).join(",");
  return `execute if block ${x} ${y} ${z} minecraft:${name} run `
    + `setblock ${x} ${y} ${z} minecraft:${name}[${state}]`;
}

// how far from the asked spot hopToGround() may land, and how far when there
// is no dry block that near
const GROUND_HOP_BLOCKS = [8, 40];

// one forceload command takes 256 chunks at most
const FORCELOAD_BLOCKS = 3200;

const movementMethods = {
  frontOf(who, distance) {
    const f = dir(who.yaw, 0), d = distance ?? D.behaviors.walking.frontDistance;
    const tx = Math.floor(who.x + f.x * d), tz = Math.floor(who.z + f.z * d);
    for (const y of [Math.floor(who.y), Math.floor(who.y) + 1, Math.floor(who.y) - 1]) {
      const feet = D.team.blockAt(tx, y, tz), head = D.team.blockAt(tx, y + 1, tz), ground = D.team.blockAt(tx, y - 1, tz);
      if (feet && head && ground && /^(air|light|short_grass|tall_grass)$/.test(feet.name) && /^(air|light)$/.test(head.name) && ground.boundingBox === "block") {
        return { x: tx + 0.5, y, z: tz + 0.5 };
      }
    }
    return { x: who.x, y: who.y, z: who.z };
  },
  async faceName(name) {
    const e = this.bot.players[name]?.entity;
    if (e) return this.bot.lookAt(e.position.offset(0, 1.6, 0), true).catch(() => {});
    const who = await locate(name);
    if (who) await this.bot.lookAt(new Vec3(who.x, who.y + 1.6, who.z), true).catch(() => {});
  },
  async comeToPlayer(player, retarget = 0) {
    const who = await locate(player);
    if (!who) { await this.say(`I can't find ${player} right now.`); return; }
    const front = await this.meetingPlace(player, who);
    if (!front) {
      await this.say(`You are out over the water, ${player}: I'll wait here.`);
      return;
    }
    const me = this.bot.entity.position;
    const d = flat(front, me);
    if (d > D.behaviors.walking.teleportBeyond) return this.teleportToPlayer(player);
    if (d > 3) {
      if (d > 20 && retarget === 0) await this.say(`Coming, ${player}! Walking over along the paths.`);
      const r = await this.walkRoute(front, { follow: player, retarget });
      if (r === "retarget") return this.comeToPlayer(player, retarget + 1);
    }
    await this.faceName(player);
    this.bot.swingArm();
  },
  async teleportToPlayer(player) {
    const who = await locate(player);
    if (!who) { await this.say(`I can't find ${player} right now.`); return; }
    const place = await this.meetingPlace(player, who);
    if (!place) {
      await this.say(`You are out over the water, ${player}: I'll wait here.`);
      return;
    }
    await rcon(`tp ${this.name} ${place.x} ${place.y} ${place.z} `
      + `facing entity ${player} eyes`);
    await rcon(`execute at ${player} run playsound minecraft:entity.enderman.teleport player @a ~ ~ ~ 0.6 1.4`);
    await this.settle();
  },
  // Walks along the shared road routes (laying a dirt footpath across
  // open lawn where there is none), or takes the train first when that
  // is faster (travelTo()). Returns what travelTo() returns.
  async walkRoute(target, opts = {}) {
    this._walking = (this._walking ?? 0) + 1;
    try {
      return await travelTo.call(this, target, opts);
    } finally {
      this._walking--;
    }
  },
  async walkIndoors(target, opts = {}) {
    const bot = this.bot;
    const here = bot.entity.position;
    const into = floorplan.containing(target), from = floorplan.containing(here);
    if (!into && !from) return null;
    const entrance = (pl) => { const [x, y, z] = String(pl.entrances?.[0] ?? "").split(",").map(Number); return Number.isFinite(x) ? { x, y, z } : null; };
    // 1. leaving a mapped building: walk its floor plan back to the front door
    if (from && from.name !== into?.name) {
      const door = entrance(from);
      if (door) {
        for (const w of floorplan.routeWaypoints(from, here, door) ?? []) { await this.openDoorsToward(w); await this.tryGoto({ x: w.x + 0.5, y: w.y, z: w.z + 0.5 }, 1.2, 15000); }
        await this.openDoorsToward(door);
        await this.tryGoto({ x: door.x + 0.5, y: door.y, z: door.z + 0.5 }, 1.5, 15000);
      }
      if (!into) return null;   // outside now: the normal route walk takes over
    }
    // 2. going into a mapped building: city routes to its doorstep, then the floor plan to the spot
    const door = entrance(into);
    if (!door || !into.cells?.length) return null;
    if (floorplan.containing(bot.entity.position)?.name !== into.name) {
      await this.walkRouteInner({ x: door.x + 0.5, y: door.y, z: door.z + 0.5 }, { ...opts, noIndoor: true });
    }
    const wps = floorplan.routeWaypoints(into, bot.entity.position, target);
    if (!wps) return null;
    for (const w of wps) {
      if (this.cancel) return "cancelled";
      await this.openDoorsToward(w);
      if (!(await this.tryGoto({ x: w.x + 0.5, y: w.y, z: w.z + 0.5 }, 1.3, 20000))) { log(this.name, `indoor waypoint ${w.x} ${w.y} ${w.z} in ${into.name} not reached`); return null; }
    }
    return (await this.tryGoto(target, 1.6, 10000)) ? `walked (floor plan of ${into.name})` : null;
  },
  async walkRouteInner(target, opts = {}) {
    const bot = this.bot, W = D.behaviors.walking;
    const me = bot.entity.position;
    const far = flat(target, me);
    if (far > W.teleportBeyond || this.current?.fast) {
      await rcon(`tp ${this.name} ${target.x} ${target.y} ${target.z}`);
      await this.settle();
      return "teleported";
    }
    // Inside a building we mapped, the sky-view route grid only sees the roof (its waypoints end up on or under the roof
    // and the bot can't reach them). Go through the front door and use the building's floor plan instead.
    if (!opts.noIndoor) {
      const r = await this.walkIndoors(target, opts).catch((e) => { log(this.name, "indoor walk failed:", e.message); return null; });
      if (r) return r;
    }
    const plan = D.routes.hasGrid() ? D.routes.plan(me, target) : null;
    if (!plan) {
      const ms = Math.max(20000, far * 800);
      await this.openDoorsToward(target);
      if (await this.tryGoto(target, 1.5, ms)) return "walked";
      if (await this.reachSmart(target, { name: opts.label }).catch(() => false)) return "walked (looked around)";
      await this.goTo(target.x, target.y, target.z, 1.5, 8000);
      return "walked";
    }
    let built = 0, lastCell = 0, stuck = 0;
    const started = Date.now();
    for (let i = 0; i < plan.waypoints.length; i++) {
      if (this.cancel) return "cancelled";
      const planned = plan.waypoints[i];
      const { detour, hop } = D.pathFix?.at(planned) ?? {};
      const wp = detour ?? planned;
      const legMs = Math.max(8000, flat(wp, bot.entity.position) * 900);
      let ok = Boolean(hop);
      if (hop) await this.standOn(wp);
      else await this.openDoorsToward(wp);
      for (let attempt = 0; attempt < 3 && !ok && !this.cancel; attempt++) {
        // widen the goal a little on retries, but never to 3 blocks: from inside a hut the waypoint outside its door is
        // 3 blocks away through the wall, and a goal that wide counted as reached without the bot moving at all
        ok = await withTimeout(bot.pathfinder.goto(new goals.GoalNear(wp.x + 0.5, wp.y, wp.z + 0.5, 1.3 + attempt * 0.5)), legMs).then(() => true).catch(() => false);
        if (!ok) { bot.pathfinder.setGoal(null); await this.openDoorsToward(wp); await sleep(400); }
      }
      if (!ok) {
        // before hopping: look around and try to deduce a way (stairs, stepping stones, a learned route)
        // (for the planned spot: a detour that fails is its, not its own)
        ok = await this.reachSmart({ x: planned.x + 0.5, y: planned.y,
          z: planned.z + 0.5 }, { passing: true,
          name: opts.label ? `${opts.label} (waypoint ${i + 1})` : "" })
          .catch(() => false);
      }
      if (!ok) {
        // the route grid may be stale here: try the next waypoints ahead instead of insisting on this one
        for (let k = i + 1; k < Math.min(plan.waypoints.length, i + 4) && !ok && !this.cancel; k++) {
          const nw = plan.waypoints[k];
          if (await this.tryGoto({ x: nw.x + 0.5, y: nw.y, z: nw.z + 0.5 }, 1.5, 12000)) { log(this.name, `skipped ahead to waypoint ${k + 1}`); i = k; ok = true; }
        }
      }
      if (!ok) {
        // truly stuck (e.g. boxed in): hop to the waypoint so we don't stand there forever
        stuck++;
        log(this.name, `stuck on the way, hopping to ${wp.x} ${wp.y} ${wp.z}`);
        await rcon(`tp ${this.name} ${wp.x + 0.5} ${wp.y} ${wp.z + 0.5}`);
        await sleep(400);
      }
      if (!opts.noPaths && built < 300) {
        const idx = plan.cells.findIndex((c, k) => k >= lastCell && c.x === wp.x && c.z === wp.z);
        if (idx > lastCell) { built += await this.buildPathAlong(plan.cells.slice(lastCell, idx + 1)); lastCell = idx; }
      }
      if (opts.player) {
        const until = Date.now() + 20000;
        let nag = 0;
        for (;;) {
          const pw = D.team.snapshot.players[opts.player];
          if (!pw || flat(pw, bot.entity.position) <= 10 || Date.now() > until || this.cancel) break;
          if (Date.now() - nag > 12000) { nag = Date.now(); await this.say(`This way, ${opts.player}!`); }
          await sleep(1000);
        }
      }
      if (opts.follow && i % 3 === 2 && (opts.retarget ?? 0) < 4) {
        const who = await locate(opts.follow);
        if (who && flat(who, target) > 6) return "retarget";
      }
        if (Date.now() - started > (far * 1500 + 120000)) { log(this.name, "walk took far too long, hopping to the target"); await rcon(`tp ${this.name} ${target.x} ${target.y} ${target.z}`); break; }
    }
    await this.goTo(target.x, target.y, target.z, 1, 8000);
    if (built) {
      D.routes.saveGrid();
      D.team.addWork({ by: this.name, type: "footpath", label: `laid ${built} blocks of dirt path`, status: "done", x: Math.floor(target.x), z: Math.floor(target.z) });
    }
    return stuck ? `walked (${stuck} shortcuts)` : "walked";
  },
  // Turns the ground of cells into dirt path where that suits, and adds the
  // new path to paths.json. Returns how many cells that were. When it fails
  // on the way, it saves what it laid so far and rejects.
  async buildPathAlong(cells) {
    const laid = [];
    try {
      for (const cell of cells) {
        if (!D.insideCity(cell.x, cell.z)
          || D.freeRoam(cell.x, cell.z)) continue;
        const ground = D.team.blockAt(cell.x, cell.y - 1, cell.z);
        const feet = D.team.blockAt(cell.x, cell.y, cell.z);
        if (!/^(grass_block|dirt|coarse_dirt|podzol)$/.test(ground?.name)
          || feet?.name !== "air") continue;
        let roofed = false;
        for (let dy = 2; dy <= 6; dy++) {
          const above = D.team.blockAt(cell.x, cell.y + dy, cell.z);
          if (above && !/^(air|light)$/.test(above.name)) {
            roofed = true;
            break;
          }
        }
        if (roofed) continue;
        this.bot.swingArm();
        await rcon(
          `setblock ${cell.x} ${cell.y - 1} ${cell.z} minecraft:dirt_path`);
        laid.push([cell.x, cell.y - 1, cell.z]);
      }
    } finally {
      if (laid.length) await D.works.addPathCells(laid, null);
    }
    return laid.length;
  },
  async goHome() {
    const home = D.state.houses[this.name];
    if (!home) return;
    const e = D.houseEntrance(home);
    await this.walkRoute({ x: e.x + 0.5, y: e.y, z: e.z + 0.5 });
  },
  async guide(player) {
    const home = D.state.houses[this.name];
    if (!home) return this.say("I don't have a house yet, sorry!");
    const e = D.houseEntrance(home);
    await this.comeToPlayer(player);
    await this.say(`Follow me, ${player}! My house is at ${e.x} ${e.y} ${e.z}.`);
    await this.walkRoute({ x: e.x + 0.5, y: e.y, z: e.z + 0.5 }, { player });
    await this.say(`Here we are, welcome to my home ${player}!`);
  },
  resolveArea(query) {
    const q = String(query ?? "").toLowerCase();
    const floorWord = { first: 1, ground: 1, second: 2, third: 3, fourth: 4, fifth: 5, top: 99 };
    let floor = q.match(/\b(\d+)(?:st|nd|rd|th)?\s*floor\b|\bfloor\s*(\d+)\b/);
    let floorN = floor ? Number(floor[1] ?? floor[2]) : null;
    for (const [w, n] of Object.entries(floorWord)) if (new RegExp(`\\b${w}\\s+floor\\b`).test(q)) floorN = n;
    const areas = D.areas();
    // a place's name or alias as whole words, or with an s added ("the
    // towers", "aidens house"): "mines" is not in "mineshaft"
    const said = (name) => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g,
      "\\$&")}s?\\b`).test(q);
    // the longest name or alias said wins, the first in the file on a tie:
    // "wolf ridge mining company" over the water park's "wolf ridge"
    let loc = null, named = "";
    for (const [place, area] of Object.entries(areas)) {
      for (const name of [place, ...(area.aliases ?? [])]) {
        if (name.length > named.length && said(name)) {
          loc = place;
          named = name;
        }
      }
    }
    if (!loc) return null;
    const list = areas[loc].areas;
    let areaKey = null;
    if (floorN !== null) {
      const floors = Object.keys(list).filter((k) => /floor/.test(k));
      areaKey = floorN === 99 ? floors[floors.length - 1] : floors.find((k) => Number(k.match(/\d+/)?.[0]) === floorN) ?? null;
    }
    // the way in, not a room that the place's name also holds: "the mines
    // entrance" is not the mine. A matching floor
    // still wins, and a place with no entrance is looked up as before
    const wayIn = /\b(entrance|outside)\b/.test(q);
    if (!areaKey && wayIn && list.entrance) areaKey = "entrance";
    // a room whose key is the very name that named the place is not meant:
    // "the planetarium" is the tower (an alias), not its planetarium room
    areaKey ??= Object.keys(list).find((room) => room !== "entrance"
      && room !== named && said(room));
    areaKey ??= Object.keys(list).find((room) =>
      (list[room].aliases ?? []).some(said));
    if (!areaKey && /\b(center|centre|middle|inside|in the)\b/.test(q)) areaKey = Object.keys(list).find((k) => /pitch|center|centre|hall|inside|main|saloon|deck/.test(k)) ?? null;
    if (!areaKey) return null;
    return { loc, areaKey, entrance: list.entrance, target: list[areaKey] };
  },
  async gotoArea(area, player) {
    this._walking = (this._walking ?? 0) + 1;
    try { return await this.gotoAreaInner(area, player); } finally { this._walking--; }
  },
  async gotoAreaInner(area, player) {
    const { loc, areaKey, entrance, target } = area;
    if (player) { await this.comeToPlayer(player); await this.say(`Follow me to the ${loc}, ${areaKey}!`); }
    if (entrance) await this.walkRoute({ x: entrance.x + 0.5, y: entrance.y, z: entrance.z + 0.5 }, { player, noPaths: D.freeRoam(entrance.x, entrance.z) });
    const key = `${loc}#${areaKey}`;
    const known = target.via ?? D.routes.cache[key];
    const trail = [];
    const sampler = setInterval(() => { const p = this.bot.entity?.position; if (p) trail.push({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }); }, 700);
    try {
      if (Array.isArray(known)) {
        for (const p of known) {
          if (this.cancel) return;
          await this.openDoorsToward(p);   // doors on the way are opened first, so the route can go through them
          let ok = await withTimeout(this.bot.pathfinder.goto(new goals.GoalNear(p.x + 0.5, p.y, p.z + 0.5, 1)), 8000).then(() => true).catch(() => false);
          if (!ok) { this.bot.pathfinder.setGoal(null); if (await this.openDoorsToward(p)) ok = await withTimeout(this.bot.pathfinder.goto(new goals.GoalNear(p.x + 0.5, p.y, p.z + 0.5, 1)), 8000).then(() => true).catch(() => false); }
          if (!ok) { this.bot.pathfinder.setGoal(null); log(this.name, `couldn't walk to ${key} step ${p.x} ${p.y} ${p.z} - hopped`); await rcon(`tp ${this.name} ${p.x + 0.5} ${p.y} ${p.z + 0.5}`); }
        }
      }
      await this.openDoorsToward(target);
      let ok = await withTimeout(this.bot.pathfinder.goto(new goals.GoalNear(target.x + 0.5, target.y, target.z + 0.5, 1)), 45000).then(() => true).catch(() => false);
      if (!ok) { this.bot.pathfinder.setGoal(null); if (await this.openDoorsToward(target)) ok = await withTimeout(this.bot.pathfinder.goto(new goals.GoalNear(target.x + 0.5, target.y, target.z + 0.5, 1)), 30000).then(() => true).catch(() => false); }
      if (!ok) { this.bot.pathfinder.setGoal(null); log(this.name, `couldn't walk the last stretch to ${key} - hopped`); await rcon(`tp ${this.name} ${target.x + 0.5} ${target.y} ${target.z + 0.5}`); }
      else if (!known && trail.length > 3) {
        const pts = trail.filter((p, i) => i === 0 || flat(p, trail[i - 1]) >= 3 || p.y !== trail[i - 1].y);
        D.routes.cache[key] = pts;
        D.saveRoutes();
        log(this.name, `learned the walking route to ${key} (${pts.length} points)`);
      }
    } finally { clearInterval(sampler); }
    if (player) await this.say(`Here we are: the ${loc}, ${areaKey}!`);
  },
  // Returns the level to aim at for place: its own y, else the level the
  // bot stands on (PlacesManager leaves y null for plain coordinates whose
  // ground it could not find).
  placeLevel(place) {
    return place.y ?? Math.floor(this.bot.entity.position.y);
  },
  async gotoPlace(query, player) {
    const area = this.resolveArea(query);
    if (area) return this.gotoArea(area, player);
    const hit = D.findPlace(query);
    if (!hit) {
      return refuse(this, `I don't know where "${query}" is yet. Stand there `
        + `and say "${this.name} remember this as ${query}".`);
    }
    const [name, p] = hit;
    const target = { x: p.x + 0.5, y: this.placeLevel(p), z: p.z + 0.5 };
    if (player) {
      await this.comeToPlayer(player);
      await this.say(`Follow me to the ${name}!`);
      await this.walkRoute(target, { player, noPaths: D.freeRoam(p.x, p.z) });
      await this.say(`Here we are at the ${name}!`);
      return;
    }
    await this.say(`Heading to the ${name}.`);
    await this.walkRoute(target, { noPaths: D.freeRoam(p.x, p.z) });
  },
  async follow(t) {
    const raw = String(t?.text ?? "").toLowerCase().replace(/^(me|us)$/, "");
    const targetName = !raw ? t.player
      : (D.team.get(raw)?.name ?? Object.keys(this.bot.players).find((n) => n.toLowerCase() === raw || n.toLowerCase().startsWith(raw)) ?? t.player);
    if (targetName === this.name) return this.say("I can't follow myself, silly!");
    this.busy = { label: `following ${targetName}` };
    if (targetName !== t.player) await this.say(`Okay, following ${targetName}!`);
    const until = Date.now() + 15 * 60000;
    while (!this.cancel && Date.now() < until) {
      const ent = this.bot.players[targetName]?.entity;
      if (!ent) {
        const who = await locate(targetName);
        if (!who) { await this.say(`I lost track of ${targetName}.`); break; }
        await this.walkRoute(this.behindOf(who), { noPaths: true });
        continue;
      }
      const yaw = ent.yaw ?? 0;
      this.bot.pathfinder.setGoal(new goals.GoalFollow(ent, 2), true);
      await sleep(1000);
    }
    this.bot.pathfinder.setGoal(null);
  },
  behindOf(who) {
    const f = dir(who.yaw, 0);
    return { x: who.x - f.x * 2, y: who.y, z: who.z - f.z * 2 };
  },
  async wander() {
    const main = D.behaviors.mainPlaces;
    const all = D.allPlaces();
    const k = main[Math.floor(Math.random() * main.length)];
    const p = all[k];
    if (!p || flat(p, this.bot.entity.position) > 200) return;
    await this.walkRoute({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 }, { noPaths: D.freeRoam(p.x, p.z) });
    await this.settle();
    this.discoverPlacesFromSigns();
  },
  // A path from my house (or the nearest road) to the player, along the route planner, laying dirt path on lawns.
  async layPath(player) {
    const who = await locate(player);
    if (!who) return this.say(`I can't find you, ${player}.`);
    const home = D.state.houses[this.name];
    const from = home ? D.houseEntrance(home) : this.bot.entity.position;
    await this.walkRoute({ x: from.x + 0.5, y: from.y, z: from.z + 0.5 }, { noPaths: true });
    await this.say(`On it, laying a path from ${home ? "my house" : "here"} to you.`);
    await this.walkRoute({ x: who.x, y: who.y, z: who.z });
    await this.say("Path's done!");
  },

  async rescueTick() {
    const bot = this.bot;
    if (!bot?.entity || this.sleepingNow || this.playing || this._rescuing || D.carts?.active) return;
    const p = bot.entity.position, now = Date.now();
    // remember what the pathfinder says, so "stuck" means it really found no way
    if (!bot._rescueEvents) {
      bot._rescueEvents = true;
      bot.on("path_update", (r) => { if (r.status === "noPath" || r.status === "timeout") this._noPathAt = Date.now(); else if (r.status === "success") this._noPathAt = null; });
      bot.on("goal_reached", () => { this._noPathAt = null; });
    }
    const feet = bot.blockAt(p.floored());
    const wet = bot.entity.isInWater || /^(water|kelp|kelp_plant|seagrass|tall_seagrass|bubble_column)$/.test(feet?.name ?? "");
    this._wetSince = wet ? (this._wetSince ?? now) : null;
    // a mine stair or tunnel is low on purpose (behaviors.deepZones)
    const low = p.y < 62 && !inDeepZone(p, D.behaviors.deepZones);
    this._lowSince = low ? (this._lowSince ?? now) : null;
    // progress = moved at least 2 blocks
    if (!this._progress || p.distanceTo(this._progress.pos) >= 2) this._progress = { pos: p.clone(), at: now };
    const still = now - this._progress.at;
    const goal = bot.pathfinder?.goal;
    const atGoal = goal && typeof goal.isEnd === "function" ? (() => { try { return goal.isEnd(p.floored()); } catch { return false; } })() : false;
    const soaked = this._wetSince && now - this._wetSince > 25000
      && still > 25000;
    let reason = null;
    if (this.diedAt && now - this.diedAt > 2500) reason = "died";
    else if (soaked) reason = "fell into the water and couldn't get out";
    else if (p.y < 50 && this._lowSince && now - this._lowSince > 10000) reason = "fell down a hole";
    else if (this._lowSince && now - this._lowSince > 30000 && still > 30000 && goal) reason = "fell down somewhere with no way out";
    else if (!this._walking && goal && !atGoal && this._noPathAt && now - this._noPathAt < 90000 && still > 90000) reason = "got stuck with no way to walk on";
    // first toward where it was going; home only when that does not help
    if (reason && /^got stuck/.test(reason)) {
      this._rescuing = true;
      const helped = await this.helpAlong(goal)
        .finally(() => { this._rescuing = false; });
      if (helped) return;
    }
    if (soaked && !this.diedAt) {
      this._rescuing = true;
      const ashore = await this.toShore()
        .finally(() => { this._rescuing = false; });
      if (ashore) {
        this._wetSince = null;
        return;
      }
    }
    if (reason) await this.rescueHome(reason);
  },
  async rescueHome(reason) {
    this._rescuing = true;
    try {
      const home = D.state.houses[this.name];
      const e = home ? D.houseEntrance(home) : D.state.playerHome;
      this.bot.pathfinder?.setGoal(null);
      await rcon(`tp ${this.name} ${e.x + 0.5} ${e.y} ${e.z + 0.5}`);
      log(this.name, `rescued (${reason}) - back at home`);
      D.lessons?.learn({ npc: this, type: this.current?.type || "walk", label: this.busy?.label || this.current?.text || "", reason }).catch(() => {});
      D.team.addWork({ by: this.name, type: "rescue", label: `${reason}, went back home`, status: "done", x: e.x, z: e.z });
      this._rescues = [...(this._rescues ?? []), Date.now()].filter((t) => Date.now() - t < 5 * 60000);
      // the same job keeps getting us stuck: give it up instead of looping
      if (this._rescues.length >= 2 && this.running) this.cancel = true;
      const forPlayer = this.current && this.current.requestedAt && !this.current.duty && !this.current.agenda && this.current.player;
      if ((forPlayer || reason === "died") && D.team.humans().length && Date.now() - (this._rescueSaid ?? 0) > 120000) {
        this._rescueSaid = Date.now();
        await this.say(`I ${reason}, so I went back to my house.${this.cancel ? " I stopped that job - ask me again if you still need it." : ""}`);
      }
      this.diedAt = null; this._wetSince = null; this._lowSince = null; this._progress = null; this._noPathAt = null;
      await this.settle();
    } finally { this._rescuing = false; }
  },

  async hold(item) {
    if (!this.bot?.entity) return;
    await rcon(`item replace entity ${this.name} weapon.mainhand with minecraft:${item ?? "air"}`);
  },
  // Puts the NPC on the highest dry block near x, z (GROUND_HOP_BLOCKS; it
  // may be a roof), also where no chunk is loaded yet. It stays where it is
  // when that is all water or lava. Returns whether it moved.
  async hopToGround(x, z) {
    for (const blocks of GROUND_HOP_BLOCKS) {
      const reply = await rcon(
        `spreadplayers ${x} ${z} 0 ${blocks} false ${this.name}`);
      if (/^spread /i.test(String(reply))) return true;
    }
    return false;
  },
  // Reaching somewhere high: put up a scaffolding column beside the spot and climb it (reused while working nearby).
  async reachUp(x, y, z) {
    const me = this.bot.entity?.position;
    if (!me) return false;
    const s = this.scaffold;
    if (s && Math.abs(s.x - x) <= 5 && Math.abs(s.z - z) <= 5 && y >= s.top - 1 && y <= s.top + 5) return true;
    if (y - me.y <= 4 && Math.hypot(x + 0.5 - me.x, z + 0.5 - me.z) <= 5 && !s) return false;
    if (s && Math.abs(s.x - x) <= 5 && Math.abs(s.z - z) <= 5 && y > s.top + 5) {
      // keep climbing the same column
      const newTop = y - 2;
      await this.hold("scaffolding");
      for (let yy = s.top + 1; yy <= newTop; yy++) {
        const b = D.team.blockAt(s.x, yy, s.z);
        if (b && !/^(air|light|cave_air)$/.test(b.name)) break;
        await rcon(`setblock ${s.x} ${yy} ${s.z} minecraft:scaffolding`);
        await rcon(`tp ${this.name} ${s.x + 0.5} ${yy + 1} ${s.z + 0.5}`);
        s.top = yy;
        await sleep(120);
      }
      await rcon(`playsound minecraft:block.scaffolding.place block @a ${s.x} ${s.top} ${s.z} 1 1`);
      return true;
    }
    if (s) await this.dropScaffold();
    const ring = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1], [2, 0], [-2, 0], [0, 2], [0, -2]];
    for (const [dx, dz] of ring) {
      const sx = x + dx, sz = z + dz, top = y - 2;
      let gy = null;
      for (let yy = top; yy >= top - 40; yy--) { const b = D.team.blockAt(sx, yy, sz); if (!b) break; if (b.boundingBox === "block" && b.name !== "scaffolding") { gy = yy; break; } }
      if (gy === null || top - gy < 2) continue;
      let clear = true;
      for (let yy = gy + 1; yy <= top + 2; yy++) { const b = D.team.blockAt(sx, yy, sz); if (!b || !/^(air|light|cave_air|short_grass|tall_grass)$/.test(b.name) || D.blocksDoorway(sx, yy, sz)) { clear = false; break; } }
      if (!clear) continue;
      await this.hold("scaffolding");
      for (let yy = gy + 1; yy <= top; yy++) {
        await rcon(`setblock ${sx} ${yy} ${sz} minecraft:scaffolding`);
        if ((yy - gy) % 2 === 0 || yy === top) await rcon(`tp ${this.name} ${sx + 0.5} ${yy + 1} ${sz + 0.5}`);
        this.bot.swingArm();
        await sleep(150);
      }
      await rcon(`playsound minecraft:block.scaffolding.place block @a ${sx} ${top} ${sz} 1 1`);
      await rcon(`tp ${this.name} ${sx + 0.5} ${top + 1} ${sz + 0.5} facing ${x + 0.5} ${y + 0.5} ${z + 0.5}`);
      this.scaffold = { x: sx, z: sz, bottom: gy + 1, top };
      log(this.name, `climbed a scaffolding tower at ${sx} ${sz} (${top - gy} high)`);
      return true;
    }
    return false;
  },
  // A scaffolding tower at a fixed column that grows to feetY; the NPC stands on top. False if the column is blocked.
  async climbScaffold(x, z, feetY) {
    const s = this.scaffold;
    if (s && (s.x !== x || s.z !== z)) await this.dropScaffold();
    let cur = this.scaffold;
    if (!cur) {
      let gy = null;
      for (let yy = feetY; yy >= feetY - 60; yy--) { const b = D.team.blockAt(x, yy, z); if (!b) return false; if (b.boundingBox === "block" && b.name !== "scaffolding") { gy = yy; break; } }
      if (gy === null) return false;
      cur = { x, z, bottom: gy + 1, top: gy };
    }
    const top = feetY - 1;
    if (top <= cur.top) { await rcon(`tp ${this.name} ${x + 0.5} ${cur.top + 1} ${z + 0.5}`); return true; }
    for (let yy = cur.top + 1; yy <= top; yy++) {
      const b = D.team.blockAt(x, yy, z);
      if (b && !/^(air|light|cave_air|short_grass|tall_grass|scaffolding)$/.test(b.name)) { if (!this.scaffold && cur.top < cur.bottom) return false; break; }
      if (D.blocksDoorway(x, yy, z)) return false;
    }
    await this.hold("scaffolding");
    this.scaffold = cur;
    for (let yy = cur.top + 1; yy <= top; yy++) {
      await rcon(`setblock ${x} ${yy} ${z} minecraft:scaffolding keep`);
      cur.top = yy;
      if ((yy - cur.bottom) % 2 === 1 || yy === top) await rcon(`tp ${this.name} ${x + 0.5} ${yy + 1} ${z + 0.5}`);
      this.bot.swingArm();
      await sleep(120);
    }
    await rcon(`playsound minecraft:block.scaffolding.place block @a ${x} ${cur.top} ${z} 1 1`);
    return true;
  },
  async dropScaffold() {
    const s = this.scaffold;
    if (!s) return;
    this.scaffold = null;
    for (let yy = s.top; yy >= s.bottom; yy--) {
      await rcon(`tp ${this.name} ${s.x + 0.5} ${Math.max(s.bottom, yy - 1)} ${s.z + 0.5}`);
      await rcon(`fill ${s.x} ${yy} ${s.z} ${s.x} ${yy} ${s.z} minecraft:air replace minecraft:scaffolding`);
      if (yy % 2 === 0) this.bot.swingArm();
      await sleep(100);
    }
    await rcon(`playsound minecraft:block.scaffolding.break block @a ${s.x} ${s.bottom} ${s.z} 1 1`);
    await this.hold("air");
  },

  async doorAssist() {
    const bot = this.bot;
    if (!bot?.entity || this.sleepingNow || this._doorBusy) return;
    this._doorBusy = true;
    try {
      this.openedDoors ??= new Map();
      const me = bot.entity.position;
      const { velocity, yaw } = bot.entity;
      const forward = Math.hypot(velocity.x, velocity.z) > 0.02 ? velocity
        : { x: -Math.sin(yaw), z: -Math.cos(yaw) };
      // how far a block's middle is ahead of the NPC, and beside its way
      const course = (block) => {
        const x = block.x + 0.5 - me.x, z = block.z + 0.5 - me.z;
        const length = Math.hypot(forward.x, forward.z);
        return { ahead: (x * forward.x + z * forward.z) / length,
          aside: Math.abs(x * forward.z - z * forward.x) / length };
      };
      for (const [k, p] of this.openedDoors) {
        const b = bot.blockAt(p);
        // shut right behind the NPC: animals get out, and mobs in. One it
        // can no longer see is left to shutDoors().
        if (b && opensByHand(b.name)) {
          const away = me.distanceTo(p.offset(0.5, 0, 0.5));
          const through = away >= GATE_CLEAR && course(p).ahead < 0;
          const far = GATE.test(b.name) ? GATE_FAR : DOOR_FAR;
          if (!through && away < far) continue;
          await rcon(closeGate(p, b));
        }
        this.openedDoors.delete(k);
      }
      if (!bot.pathfinder?.isMoving?.()) return;
      this._doorIds ??= Object.values(bot.registry.blocksByName)
        .filter(({ name }) => opensByHand(name)).map(({ id }) => id);
      for (const p of bot.findBlocks({ matching: this._doorIds, maxDistance: 2.5, count: 4 })) {
        const b = bot.blockAt(p);
        if (!b || this.openedDoors.has(`${p.x},${p.y},${p.z}`)) continue;
        const props = b.getProperties();
        if (props.half === "upper" || String(props.open) === "true") continue;
        const { ahead, aside } = course(p);
        // a gate it only walks past stays shut
        if (ahead <= 0 || (GATE.test(b.name) && aside > GATE_ASIDE)) continue;
        await bot.activateBlock(b).catch(() => {});
        this.openedDoors.set(`${p.x},${p.y},${p.z}`, p);
      }
    } finally { this._doorBusy = false; }
  },
  // A closed wooden door between us and where we're going: walk up to it and open it (the pathfinder treats closed
  // doors as walls). Uses the shared door table and the door's exact block state, so it never guesses.
  async openDoorsToward(target) {
    const bot = this.bot;
    if (!bot?.entity) return 0;
    await this.passGates(target);
    const me = bot.entity.position;
    const tv = { x: target.x - me.x, z: target.z - me.z }, tl = Math.hypot(tv.x, tv.z) || 1;
    let doors = readJSON(DATA("doors.json"), { doors: [] }).doors
      .filter((d) => d.upper && Math.abs(d.y - me.y) <= 2 && Math.hypot(d.x + 0.5 - me.x, d.z + 0.5 - me.z) <= 12)
      .filter((d) => ((d.x + 0.5 - me.x) * tv.x + (d.z + 0.5 - me.z) * tv.z) / tl > -0.5 && Math.hypot(target.x - d.x, target.z - d.z) <= tl + 2)
      .sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z));
    // a double door is two adjacent tiles; treat them as one doorway (nearest tile) or passDoor's back-and-forth
    // step on each tile independently ping-pongs the bot between them forever (seen at Gemini's front door).
    doors = doors.filter((d, i) => !doors.slice(0, i).some((m) => m.y === d.y && Math.abs(m.x - d.x) <= 1 && Math.abs(m.z - d.z) <= 1));
    let opened = 0;
    for (const d of doors) {
      // only doors we actually have to walk through
      if (!this.doorBetween(d, me, target)) continue;
      const closed = await blockIs(d.x, d.y, d.z, "#wooden_doors[open=false]");
      if (!closed) {
        await this.passDoor(d);
        opened++;
        continue;
      }
      if (Math.hypot(d.x + 0.5 - me.x, d.z + 0.5 - me.z) > 5) await withTimeout(bot.pathfinder.goto(new goals.GoalNear(d.x + 0.5, d.y, d.z + 0.5, 2)), 8000).catch(() => bot.pathfinder.setGoal(null));
      await bot.lookAt(new Vec3(d.x + 0.5, d.y + 1, d.z + 0.5), true).catch(() => {});
      bot.swingArm();
      const openState = (s) => s.replace(/open=false/, "open=true");
      await rcon(`setblock ${d.x} ${d.y + 1} ${d.z} ${openState(d.upper)}`);
      await rcon(`setblock ${d.x} ${d.y} ${d.z} ${openState(d.lower)}`);
      await rcon(`playsound minecraft:block.wooden_door.open block @a ${d.x} ${d.y} ${d.z} 1 1`);
      this.openedDoors ??= new Map();
      this.openedDoors.set(`${d.x},${d.y},${d.z}`, new Vec3(d.x, d.y, d.z));
      log(this.name, `opened the door at ${d.x} ${d.y} ${d.z}`);
      opened++;
      await sleep(350);
      await this.passDoor(d);
    }
    return opened;
  },
  // Goes through each city gate (lib/gates.js) between the NPC and target:
  // opens it, walks through, and shuts it again unless someone else is
  // there. Opens no more gates once the job is cancelled.
  async passGates(target) {
    for (const gate of D.behaviors.gates ?? []) {
      if (this.cancel) return;
      const me = this.bot.entity.position, door = gates.asDoor(gate, me);
      if (Math.abs(door.y - me.y) > 3) continue;
      if (!this.doorBetween(door, me, target)) continue;
      await gates.setGate(this, gate, true);
      await this.passDoor(door);
      if (await gates.inUse(gate, this.name)) continue;
      await gates.setGate(this, gate, false);
    }
  },
  // Takes the train to the mine (lib/mineline.js) from board by way of stops,
  // and takes the cart off the track where the ride ends, also when it fails:
  // into the station's chest, if there is one. From the city it first walks
  // to the platform outside the wall, and coming home it goes back in over
  // the wall. The line's chunks are kept loaded for the ride: a cart stands
  // still where they are not. After a crash they stay loaded until the next
  // ride ends. One NPC rides at a time. Returns whether it got there (opts
  // are those of the walk); false also when there are no carts, another NPC
  // rides, the minecart chase is on or the job was cancelled. Empty carts
  // left on the track, away from human players, are taken off first.
  async rideMineLine({ board, stops }, opts = {}) {
    const { stations: [city], entrance } = D.behaviors.mineLine;
    const alight = stops.at(-1), at = ([x, y, z]) =>
      ({ x: x + 0.5, y, z: z + 0.5 });
    const taken = () =>
      !D.carts || D.carts.active || D.carts.mineRider;
    if (taken()) return false;
    if (board === city) await this.walkRouteInner(at(entrance), opts);
    if (board.platform) await this.stepTo(at(board.platform));
    if (this.cancel || taken()) return false;
    D.carts.mineRider = this.name;
    const track = this.mineLineChunks(alight, board);
    let rode;
    try {
      for (const box of track) await rcon(`forceload add ${box}`);
      await sleep(3000);   // until the carts in those chunks are there too
      await D.carts.clearTrack(track, city);
      log(this.name, `taking the mine train ${board.name} > ${alight.name}`);
      const blocks = travel.distance(at(board.dispenser),
        at(alight.dispenser));
      rode = await D.carts.ride(this, board, alight, stops,
        60000 + blocks * 400);
      await D.carts.putAway(this.name, rode ? alight : board);
    } finally {
      for (const box of track) {
        await rcon(`forceload remove ${box}`).catch((error) =>
          log(this.name, `mine train: ${box} stays loaded:`, error.message));
      }
      D.carts.mineRider = null;
    }
    if (!rode) log(this.name, "the mine train did not get me there");
    if (rode && alight.platform) await this.stepTo(at(alight.platform));
    if (rode && alight === city) await this.stepTo(at(entrance));
    return rode;
  },
  // Returns the mine line's track as "x1 z1 x2 z2" boxes, none longer than
  // one forceload command takes; the last part reaches as far west as the
  // stops of the ride.
  mineLineChunks(...stops) {
    const { track } = D.behaviors.mineLine;
    const west = Math.min(...stops.map(({ dispenser }) => dispenser[0]));
    return track.flatMap(([x1, z1, x2, z2], index) => {
      const from = index === track.length - 1 ? Math.min(x1, west) : x1;
      const boxes = [];
      for (let east = x2; east >= from; east -= FORCELOAD_BLOCKS) {
        const end = Math.max(from, east - FORCELOAD_BLOCKS + 1);
        boxes.push(`${end} ${z1} ${east} ${z2}`);
      }
      return boxes;
    });
  },
  // Walks the few steps to spot, and hops there when that fails; stays
  // where it is when the job is cancelled.
  async stepTo(spot) {
    if (this.cancel) return;
    if (await this.tryGoto(spot, 1, 8000).catch(() => false)) return;
    if (this.cancel) return;
    await rcon(`tp ${this.name} ${spot.x} ${spot.y} ${spot.z}`);
    await sleep(500);
  },
  // Presses the button at x, y, z by hand, as a player does. Does nothing
  // when the NPC sees no button there; an error is logged, not thrown.
  async pressButton(x, y, z) {
    const button = this.bot.blockAt(new Vec3(x, y, z));
    if (!/_button$/.test(button?.name)) return;
    await this.bot.activateBlock(button)
      .catch((error) => log(this.name, `button: ${error.message}`));
  },
  // is this doorway between us and the target (we're on one side of it, the target on the other)?
  doorBetween(d, me, target) {
    const ax = /north|south/.test(String(d.facing)) ? [0, 1] : [1, 0];
    const s1 = (me.x - (d.x + 0.5)) * ax[0] + (me.z - (d.z + 0.5)) * ax[1];
    const s2 = (target.x + 0.5 - (d.x + 0.5)) * ax[0] + (target.z + 0.5 - (d.z + 0.5)) * ax[1];
    if (Math.sign(s1) === Math.sign(s2) || Math.abs(s1) >= 12) return false;   // houses are ~10 deep: the bed is 8+ blocks from the front door
    // The line to the target must cross the door's wall near the doorway. Walking past a hut, the line crosses the
    // hut's wall a few blocks beside its door, and passing that door walked the bot into the hut.
    const t = s1 / (s1 - s2);
    const lat = (p, off) => (p.x + off) * ax[1] + (p.z + off) * ax[0];
    return Math.abs(lat(me, 0) + t * (lat(target, 0.5) - lat(me, 0)) - lat(d, 0.5)) <= 2.5;
  },
  // walk through an open doorway like a player: line up in front of it, face through, step across
  async passDoor(d) {
    const bot = this.bot;
    const ax = /north|south/.test(String(d.facing)) ? [0, 1] : [1, 0];
    const me = bot.entity.position;
    const side = ((me.x - (d.x + 0.5)) * ax[0] + (me.z - (d.z + 0.5)) * ax[1]) >= 0 ? 1 : -1;
    const near = { x: d.x + 0.5 + ax[0] * side * 1.3, z: d.z + 0.5 + ax[1] * side * 1.3 };
    const far = { x: d.x + 0.5 - ax[0] * side * 1.5, z: d.z + 0.5 - ax[1] * side * 1.5 };
    await withTimeout(bot.pathfinder.goto(new goals.GoalNear(near.x, d.y, near.z, 0.9)), 8000).catch(() => bot.pathfinder.setGoal(null));
    bot.pathfinder.setGoal(null);
    await bot.lookAt(new Vec3(far.x, d.y + 1.6, far.z), true).catch(() => {});
    bot.setControlState("forward", true);
    const until = Date.now() + 3000;
    while (Date.now() < until && Math.hypot(bot.entity.position.x - far.x, bot.entity.position.z - far.z) > 0.6) {
      await bot.lookAt(new Vec3(far.x, d.y + 1.6, far.z), true).catch(() => {});
      await sleep(100);
    }
    bot.setControlState("forward", false);
    const through = Math.sign((bot.entity.position.x - (d.x + 0.5)) * ax[0] + (bot.entity.position.z - (d.z + 0.5)) * ax[1]) !== side;
    log(this.name, through ? `walked through the door at ${d.x} ${d.y} ${d.z}` : `couldn't get through the door at ${d.x} ${d.y} ${d.z}`);
    return through;
  },

  async tpto(t) {
    const area = this.resolveArea(t.text);
    const hit = area ? { x: area.target.x, y: area.target.y, z: area.target.z, name: `${area.loc} ${area.areaKey}` } : (() => { const h = D.findPlace(t.text); return h ? { ...h[1], name: h[0] } : null; })();
    if (!hit) return this.say(`I don't know where ${t.text} is.`);
    // a teleport needs a real ground level: the bot's own would drop it
    // into rock or air
    if (hit.y === null) {
      return this.say(`I can't see the ground at ${t.text}, so I won't `
        + "teleport there.");
    }
    await rcon(`tp ${this.name} ${hit.x + 0.5} ${hit.y} ${hit.z + 0.5}`);
    await this.settle();
    return `teleported to ${hit.name}`;
  },

  topath(t) {
    const g = D.routes.grid;
    if (!g) return;
    const me = this.bot.entity.position;
    let best = null, bd = Infinity;
    for (let dx = -30; dx <= 30; dx++) for (let dz = -30; dz <= 30; dz++) {
      const i = D.routes.idx(Math.floor(me.x) + dx, Math.floor(me.z) + dz);
      if (i < 0 || g.cost[i] <= 0 || g.cost[i] > 1.9) continue;
      const d = dx * dx + dz * dz;
      if (d < bd) { bd = d; best = { x: Math.floor(me.x) + dx + 0.5, y: g.y[i], z: Math.floor(me.z) + dz + 0.5 }; }
    }
    if (best && bd > 2) return this.walkRoute(best, { noPaths: true });
  }
};

// Gives the pathfinder of a bot the rules by which NPCs walk: no digging, no
// towers, and through what opensByHand(), as doorAssist (every 350 ms) opens
// it in front of a walking bot. To the pathfinder a door is a wall, open or
// not. Its own door opening (canOpenDoors) stays off: it clicks doors that
// are already open shut again. The fighting plugin sets its own rules in a
// fight and never puts the others back, so it gets the same ones.
function setWalkingRules(bot) {
  const moves = new Movements(bot);
  moves.canDig = false;
  moves.allow1by1towers = false;
  moves.allowParkour = true;
  const doorIds = new Set(Object.values(bot.registry.blocksByName)
    .filter(({ name }) => opensByHand(name)).map(({ id }) => id));
  const getBlock = moves.getBlock.bind(moves);
  moves.getBlock = (...spot) => {
    const block = getBlock(...spot);
    if (doorIds.has(block.type)) {
      block.safe = true;
      block.physical = false;
    }
    return block;
  };
  bot.pathfinder.setMovements(moves);
  if (bot.pvp) bot.pvp.movements = moves;
}

module.exports = {
  opensByHand,
  setWalkingRules,
  movementMethods,
};
