// PlacesManager: manages town landmarks, recorded places, sign-discovered locations, and house coordinates.
const fs = require("fs");
const path = require("path");
const { readJSON, writeJSON, log } = require("./core");

const PLACES_PATH = path.join(__dirname, "..", "places.json");
const STOP_WORDS = new Set(["the", "to", "my", "your", "our", "a", "an", "of", "at", "in", "me", "take", "go", "please", "show", "way", "where", "is"]);

class PlacesManager {
  constructor(options = {}) {
    this.filePath = options.filePath || PLACES_PATH;
    this.places = {};
    this.state = options.state || {};
    this.houseEntrance = options.houseEntrance || ((h) => h.door ?? h);
    this.load();
  }

  load() {
    this.places = readJSON(this.filePath, {});
    return this.places;
  }

  save() {
    writeJSON(this.filePath, this.places);
  }

  all() {
    const out = { ...this.places };
    if (this.state && this.state.houses) {
      for (const [n, h] of Object.entries(this.state.houses)) {
        const e = this.houseEntrance(h);
        out[`${n.toLowerCase()} house`] = { x: e.x, y: e.y, z: e.z, desc: `${n}'s medieval house` };
      }
    }
    if (this.state && this.state.playerHome) {
      const a = this.state.playerHome.approach ?? this.state.playerHome;
      out["player house"] = { x: a.x, y: a.y ?? 69, z: a.z, desc: "the players' home, the converted pillager watchtower" };
    }
    return out;
  }

  find(query) {
    const all = this.all();
    const q = String(query ?? "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
    if (!q) return null;
    // a place's alias beats a sign that says the same: "planetarium" is
    // the tower, not the sign under its dome
    const own = all[q]?.source !== "sign" ? null : Object.entries(all).find(
      ([, place]) => place.aliases?.includes(q));
    if (own) return own;
    if (all[q]) return [q, all[q]];
    const words = q.split(" ").filter((w) => w.length > 1 && !STOP_WORDS.has(w));
    let best = null, bestScore = 0;
    for (const [k, v] of Object.entries(all)) {
      const hay = new Set(`${k} ${v.desc ?? ""} ${(v.aliases ?? []).join(" ")}`.toLowerCase().split(/[^a-z0-9]+/));
      let s = 0;
      for (const w of words) if (hay.has(w) || hay.has(w.replace(/s$/, ""))) s++;
      if (k.includes(q)) s += 2;
      if (s > bestScore) { bestScore = s; best = [k, v]; }
    }
    return best;
  }

  summary(limit = 45) {
    const entries = Object.entries(this.all()).sort((a, b) => (a[1].source === "sign") - (b[1].source === "sign"));
    return entries.slice(0, limit).map(([k, v]) => `${k} (${v.x} ${v.y} ${v.z})`).join("; ");
  }

  discoverFromSigns(bot, who = "bot") {
    if (!bot || !bot.registry || !bot.registry.blocksByName) return 0;
    const ids = Object.values(bot.registry.blocksByName).filter((b) => /_sign$/.test(b.name)).map((b) => b.id);
    const IGNORE = /^(floor \d+|home|away|\d+|press button|\+ push forward|exit to|welcome to|<- west|east ->|take the|spiral stairs|\(top floor\)|look up!?|look for gold!?|west|east)$/i;
    let added = 0;
    for (const p of bot.findBlocks({ matching: ids, maxDistance: 64, count: 300 })) {
      const blk = bot.blockAt(p);
      let text = "";
      try { text = (blk.getSignText?.() ?? [])[0] ?? ""; } catch {}
      const lines = String(text).split("\n").map((l) => l.trim()).filter((l) => l && !IGNORE.test(l));
      if (!lines.length) continue;
      const key = lines.slice(0, 2).join(" ").toLowerCase().replace(/[^a-z0-9 '&-]/g, "").trim().slice(0, 40);
      if (!key || key.length < 4) continue;
      const existing = this.places[key];
      if (existing && existing.source !== "sign") continue;
      if (existing && existing.x === p.x && existing.z === p.z) continue;
      this.places[key] = { x: p.x, y: p.y, z: p.z, desc: `sign: ${lines.join(" / ")}`, source: "sign" };
      added++;
    }
    if (added) {
      this.save();
      log(who, `learned ${added} places from signs`);
    }
    return added;
  }
}

module.exports = { PlacesManager, STOP_WORDS };
