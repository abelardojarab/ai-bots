// Town animal registry (animals.json): a census every 30 minutes of the animals inside the city, so any NPC can
// find "Biscuit", "the brown horse" or "a chicken" when a player asks to catch, tame, feed or pet one.
const path = require("path");
const { log, rcon, readJSON, writeJSON } = require("./core");

const FILE = path.join(__dirname, "..", "animals.json");
const TYPES = ["horse", "donkey", "mule", "llama", "camel", "cow", "mooshroom", "sheep", "pig", "chicken", "goat", "rabbit",
  "wolf", "cat", "parrot", "fox", "armadillo", "sniffer", "turtle", "frog"];
// animals that get a proper name in the registry (and a visible name tag once tamed or caught)
const NAMED = new Set(["horse", "donkey", "mule", "llama", "camel", "wolf", "cat", "parrot", "fox", "sniffer"]);
const NAMES = ["Pepper", "Clover", "Hazel", "Juniper", "Maple", "Nutmeg", "Olive", "Pickles", "Rusty", "Sable", "Thistle", "Willow",
  "Acorn", "Bramble", "Cinder", "Dusty", "Ember", "Fern", "Ginger", "Honey", "Ivy", "Jasper", "Kiwi", "Lucky", "Mocha", "Nova",
  "Oreo", "Pip", "Quill", "Rosie", "Scout", "Toffee", "Umber", "Velvet", "Whiskers", "Ziggy", "Apollo", "Bella", "Cocoa", "Daisy"];
const FOOD = {
  horse: ["golden_carrot", "apple", "wheat", "hay_block"], donkey: ["golden_carrot", "apple", "wheat"], mule: ["golden_carrot", "apple", "wheat"],
  llama: ["hay_block", "wheat"], camel: ["cactus"], cow: ["wheat"], mooshroom: ["wheat"], sheep: ["wheat"], goat: ["wheat"],
  pig: ["carrot", "potato", "beetroot"], chicken: ["wheat_seeds", "melon_seeds", "pumpkin_seeds"], rabbit: ["carrot", "dandelion"],
  wolf: ["cooked_beef", "beef", "cooked_porkchop", "porkchop", "cooked_chicken", "chicken", "bone"], cat: ["cod", "salmon"],
  parrot: ["wheat_seeds"], fox: ["sweet_berries", "glow_berries"], armadillo: ["spider_eye"], sniffer: ["torchflower_seeds"],
  turtle: ["seagrass"], frog: ["slime_ball"],
};
// taming needs these (wolves bones, cats fish, parrots seeds); horses & co. just need patience
const TAME_ITEM = { wolf: "bone", cat: "cod", parrot: "wheat_seeds" };
const TAMEABLE = new Set(["horse", "donkey", "mule", "llama", "wolf", "cat", "parrot"]);
const uuidFromInts = (ints) => ints.map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
const plural = (t, n) => (n === 1 || /sheep|fish/.test(t) ? t : `${t}s`);

class Animals {
  constructor(placesFn, boxesFn) {
    this.placesFn = placesFn;
    this.boxesFn = boxesFn;   // [{x1,z1,x2,z2}] the city area to count
    this.reg = readJSON(FILE, { animals: {}, censuses: [] });
  }
  save() { writeJSON(FILE, this.reg); }
  list() { return Object.values(this.reg.animals).filter((a) => a.status !== "gone"); }

  nearestPlace(p) {
    let best = null, bd = 50;
    for (const [k, v] of Object.entries(this.placesFn())) {
      if (v.source === "sign") continue;
      const d = Math.abs(v.x - p.x) + Math.abs(v.z - p.z);
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  }

  parse(nbt) {
    const pos = nbt.match(/Pos: \[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/);
    if (!pos) return null;
    const owner = nbt.match(/Owner: \[I; (-?\d+), (-?\d+), (-?\d+), (-?\d+)\]/);
    return {
      pos: { x: Math.floor(+pos[1]), y: Math.floor(+pos[2]), z: Math.floor(+pos[3]) },
      customName: nbt.match(/CustomName: "([^"]*)"/)?.[1] ?? null,
      owner: owner ? uuidFromInts(owner.slice(1, 5).map(Number)) : null,
      tame: /Tame: 1b/.test(nbt) || !!owner,
      baby: /\bAge: -\d+/.test(nbt),
      leashed: /\bleash: /.test(nbt),
      tags: [...(nbt.match(/Tags: \[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]),
    };
  }
  async readOne(uuid) {
    const r = await rcon(`data get entity ${uuid}`);
    if (!r || /No entity|not found|Found no/i.test(r)) return null;
    return this.parse(r);
  }

  async census() {
    const used = new Set(this.list().map((a) => a.name).filter(Boolean));
    for (const p of Object.values(this.reg.animals)) if (p.npcPet && p.name) used.add(p.name);
    // two animals with one name: the one without a real name tag gets a new name
    const seenNames = new Map();
    for (const a of this.list()) { if (!a.name) continue; if (seenNames.has(a.name) && !a.npcPet) { delete a.name; } else seenNames.set(a.name, a); }
    const seen = new Set();
    const counts = {};
    for (const b of this.boxesFn()) {
      for (const type of TYPES) {
        const r = await rcon(`execute as @e[type=minecraft:${type},x=${b.x1},y=40,z=${b.z1},dx=${b.x2 - b.x1},dy=140,dz=${b.z2 - b.z1}] run data get entity @s UUID`);
        const uuids = [...String(r ?? "").matchAll(/\[I; (-?\d+), (-?\d+), (-?\d+), (-?\d+)\]/g)].map((m) => uuidFromInts(m.slice(1, 5).map(Number)));
        for (const uuid of uuids) {
          if (seen.has(uuid)) continue;
          seen.add(uuid);
          const cur = await this.readOne(uuid);
          if (!cur) continue;
          counts[type] = (counts[type] ?? 0) + 1;
          let a = this.reg.animals[uuid];
          if (!a) a = this.reg.animals[uuid] = { uuid, type, since: new Date().toISOString() };
          if (cur.customName) { a.name = cur.customName; used.add(cur.customName); }
          else if (!a.name && NAMED.has(type)) { a.name = NAMES.find((n) => !used.has(n)) ?? null; if (a.name) used.add(a.name); }
          const petOf = cur.tags.find((t) => t.startsWith("pet_"));
          Object.assign(a, { pos: cur.pos, tame: cur.tame, owner: cur.owner, baby: cur.baby, npcPet: petOf ? petOf.slice(4) : undefined,
            near: this.nearestPlace(cur.pos), status: "ok", seen: new Date().toISOString() });
        }
      }
    }
    const cutoff = Date.now() - 24 * 3600000;
    for (const [uuid, a] of Object.entries(this.reg.animals)) {
      if (seen.has(uuid)) continue;
      if (a.status !== "gone") { a.status = "gone"; a.goneAt = new Date().toISOString(); }
      else if (Date.parse(a.goneAt ?? 0) < cutoff) delete this.reg.animals[uuid];   // forget animals gone for a day
    }
    this.reg.censuses = [...(this.reg.censuses ?? []), { at: new Date().toISOString(), counts }].slice(-48);
    this.reg.at = new Date().toISOString();
    this.save();
    log("animals", `census: ${seen.size} animals`, JSON.stringify(counts));
    return counts;
  }

  countsText() {
    const c = {};
    for (const a of this.list()) c[a.type] = (c[a.type] ?? 0) + 1;
    const parts = Object.entries(c).sort((a, b) => b[1] - a[1]).map(([t, n]) => `${n} ${plural(t, n)}`);
    return parts.length ? parts.join(", ") : "no animals counted yet";
  }
  summary(limit = 14) {
    const named = this.list().filter((a) => a.name).slice(0, limit)
      .map((a) => `${a.name} the ${a.type}${a.npcPet ? ` (${a.npcPet}'s pet)` : a.tame ? " (tame)" : ""}${a.near ? ` near the ${a.near}` : ""}`);
    return `Animals in town: ${this.countsText()}.${named.length ? ` Named: ${named.join("; ")}.` : ""}`;
  }

  // "Biscuit", "the horse", "a chicken", "that cow" -> the matching registry animal closest to `near`
  find(text, near) {
    const q = String(text ?? "").toLowerCase();
    const all = this.list();
    const byName = all.find((a) => a.name && new RegExp(`\\b${a.name.toLowerCase()}\\b`).test(q));
    if (byName) return byName;
    const type = TYPES.find((t) => new RegExp(`\\b${t}(s|es)?\\b`).test(q)) ?? (/\bpupp(y|ies)|dog\b/.test(q) ? "wolf" : /\bkitt(y|en)\b/.test(q) ? "cat" : /\bpony\b/.test(q) ? "horse" : /\bbunny\b/.test(q) ? "rabbit" : null);
    if (!type) return null;
    let pool = all.filter((a) => a.type === type);
    if (/\bwild|untamed\b/.test(q)) pool = pool.filter((a) => !a.tame);
    if (/\bbaby\b/.test(q)) pool = pool.filter((a) => a.baby);
    if (!/\b(pet|biscuit|maple|comet)\b/.test(q)) pool = pool.filter((a) => !a.npcPet).concat(pool.filter((a) => a.npcPet));
    const d = (a) => (near && a.pos ? Math.abs(a.pos.x - near.x) + Math.abs(a.pos.z - near.z) : 0);
    return pool.sort((a, b) => d(a) - d(b))[0] ?? null;
  }
  update(uuid, patch) { if (this.reg.animals[uuid]) { Object.assign(this.reg.animals[uuid], patch); this.save(); } }
}

module.exports = { Animals, FOOD, TAME_ITEM, TAMEABLE, TYPES };
