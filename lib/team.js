// The team brain shared by every NPC: who is where, what everyone is doing, the common work log,
// shared vision (any NPC's loaded world can answer "what block is there"), wall contour and schedules.
const path = require("path");
const { Vec3 } = require("vec3");
const { log, rcon, locate, readJSON, writeJSON } = require("./core");

const DIR = path.join(__dirname, "..");
const WORK_PATH = path.join(DIR, "work.json");
const TEAM_PATH = path.join(DIR, "team_state.json");

function pointInPolygon(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);

class Team {
  constructor(behaviors) {
    this.behaviors = behaviors;
    this.members = new Map();
    this.snapshot = { npcs: {}, players: {} };
    this.work = readJSON(WORK_PATH, { nextId: 1, entries: [] });
    const saved = readJSON(TEAM_PATH, {});
    this.schedule = saved.schedule ?? {};
    this.excluded = new Set(["surveyor"]);
  }

  add(ai) { this.members.set(ai.name, ai); }
  get(name) {
    const n = String(name ?? "").toLowerCase().replace(/[^a-z0-9_]/g, "");
    return [...this.members.values()].find((m) => m.name.toLowerCase() === n) ?? null;
  }
  isNpc(name) { return !!this.get(name); }
  online() { return [...this.members.values()].filter((m) => m.bot?.entity); }
  idle(except) { return this.online().filter((m) => !m.running && m.name !== except); }
  humans() {
    const any = this.online()[0];
    if (!any) return [];
    return Object.keys(any.bot.players).filter((p) => !this.isNpc(p) && !this.excluded.has(p.toLowerCase()));
  }

  // ---------- walls ----------
  insideOuter(x, z) { return pointInPolygon(x + 0.5, z + 0.5, this.behaviors.walls.outer); }
  wallsSummary() {
    const w = this.behaviors.walls;
    return `The outer city wall runs clockwise through the corners ${w.outer.map(([x, z]) => `(${x},${z})`).join(" -> ")} and back; ` +
      `${w.inner.map((i) => `the ${i.name} runs from (${i.from}) to (${i.to}) with gates at ${i.gates.map((g) => `(${g})`).join(" and ")}`).join("; ")}; ` +
      `outer gates: ${Object.entries(w.gates).map(([k, v]) => `${k} (${v})`).join(", ")}; the wall train runs on top of the outer wall at y ${w.railY} with stations: ${w.stations.join(", ")}.`;
  }

  // ---------- shared vision ----------
  blockAt(x, y, z) {
    const v = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
    for (const m of this.online()) {
      const b = m.bot.blockAt(v);
      if (b) return b;
    }
    return null;
  }
  entities() {
    const seen = new Map();
    for (const m of this.online()) {
      for (const e of Object.values(m.bot.entities)) {
        if (!e?.position || seen.has(e.id)) continue;
        seen.set(e.id, e);
      }
    }
    return [...seen.values()];
  }

  // ---------- tracking ----------
  async track() {
    const now = Date.now();
    for (const m of this.online()) {
      const loc = await locate(m.name);
      if (!loc) continue;
      this.snapshot.npcs[m.name] = { ...loc, busy: m.busy?.label ?? null, queued: m.queue.length, at: now };
    }
    for (const h of this.humans()) {
      const loc = await locate(h);
      if (loc) this.snapshot.players[h] = { ...loc, at: now };
    }
    for (const [k, v] of Object.entries(this.snapshot.players)) if (now - v.at > 120000) delete this.snapshot.players[k];
  }
  where(name) {
    return this.snapshot.players[name] ?? this.snapshot.npcs[name] ?? null;
  }
  teamSummary(self) {
    const parts = [];
    for (const [n, v] of Object.entries(this.snapshot.npcs)) {
      if (n === self) continue;
      parts.push(`${n} is at ${Math.floor(v.x)} ${Math.floor(v.y)} ${Math.floor(v.z)} and is ${v.busy ?? "free"}`);
    }
    for (const [n, v] of Object.entries(this.snapshot.players)) parts.push(`player ${n} is at ${Math.floor(v.x)} ${Math.floor(v.y)} ${Math.floor(v.z)}`);
    return parts.join("; ");
  }

  // ---------- shared work log ----------
  addWork(entry) {
    const id = this.work.nextId++;
    this.work.entries.push({ id, status: "in_progress", started: Date.now(), ...entry });
    if (/^(blocked|failed|stopped)$/.test(entry.status ?? "") && this.onFailure) { try { this.onFailure(entry); } catch {} }
    if (this.work.entries.length > 600) this.work.entries = this.work.entries.slice(-600);
    this.saveWork();
    return id;
  }
  updateWork(id, patch) {
    const e = this.work.entries.find((w) => w.id === id);
    if (!e) return;
    Object.assign(e, patch);
    if (patch.status && patch.status !== "in_progress") e.finished = Date.now();
    this.saveWork();
  }
  saveWork() { try { writeJSON(WORK_PATH, this.work); } catch (e) { log("team", "work log save failed:", e.message); } }
  recentWork(n = 10) {
    return this.work.entries.slice(-n).map((w) =>
      `${hhmm(w.started)} ${w.by} ${w.label ?? w.type}${w.x !== undefined ? ` at ${w.x} ${w.z}` : ""}: ${w.status}${w.result ? ` (${w.result})` : ""}`).join("; ");
  }
  similarWork(type, pos, radius, minutes, statuses = ["done", "in_progress"]) {
    const since = Date.now() - minutes * 60000;
    for (let i = this.work.entries.length - 1; i >= 0; i--) {
      const w = this.work.entries[i];
      if (w.started < since) break;
      if (w.type !== type || !statuses.includes(w.status)) continue;
      if (pos && w.x !== undefined && Math.abs(w.x - pos.x) + Math.abs(w.z - pos.z) > radius) continue;
      return w;
    }
    return null;
  }

  // ---------- schedules ----------
  due(key, minutes) { return Date.now() - (this.schedule[key] ?? 0) >= minutes * 60000; }
  mark(key) { this.schedule[key] = Date.now(); this.persist(); }
  persist() {
    try { writeJSON(TEAM_PATH, { schedule: this.schedule, snapshot: this.snapshot, savedAt: new Date().toISOString() }); } catch {}
  }
  // Pick the next member for a rotating duty (so the same NPC isn't always chosen).
  rotate(key, candidates) {
    if (!candidates.length) return null;
    const names = [...this.members.keys()];
    const last = this.schedule[`${key}:last`];
    const order = last ? [...names.slice(names.indexOf(last) + 1), ...names.slice(0, names.indexOf(last) + 1)] : names;
    const pick = order.map((n) => candidates.find((c) => c.name === n)).find(Boolean) ?? candidates[0];
    this.schedule[`${key}:last`] = pick.name;
    return pick;
  }
}

module.exports = { Team, pointInPolygon };
