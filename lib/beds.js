// Bed registry (beds.json): which bed belongs to whom - human players, NPCs and villagers.
// A human sleeping in a bed always wins it: the NPC or villager who had it is moved to a free bed, and a new bed is
// only placed when there is no free one left.
const path = require("path");
const { Vec3 } = require("vec3");
const { log, rcon, readJSON, writeJSON } = require("./core");
const floorplan = require("./floorplan");
// Beds only ever go INSIDE a real house (roof, walls, reachable floor, not on a street, stairs or doorway) - see
// floorplan.bedSpot(). If no house has room, no bed is placed: the villager waits and the team is told a house is needed.
const NOT_A_HOUSE = /stall|pen|market|plaza|field|farm$|pier|dock/;

const FILE = path.join(__dirname, "..", "beds.json");
const key = (p) => `${p.x},${p.y},${p.z}`;
const near1 = (a, b) => Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.z - b.z) <= 1;

class Beds {
  constructor() { this.reg = readJSON(FILE, { beds: {}, events: [] }); }
  save() { writeJSON(FILE, this.reg); }
  all() { return Object.values(this.reg.beds); }
  // the registry bed that covers this block (a bed is two blocks; we store the head)
  at(p) { return this.reg.beds[key(p)] ?? this.all().find((b) => near1(b, p) && (b.x === p.x || b.z === p.z) && b.y === p.y) ?? null; }

  // learn beds around a bot (heads only)
  learn(bot, radius = 24) {
    const ids = Object.values(bot.registry.blocksByName).filter((b) => b.name.endsWith("_bed")).map((b) => b.id);
    const spots = bot.findBlocks({ matching: ids, maxDistance: radius, count: 200 });
    let added = 0;
    for (const p of spots) {
      const b = bot.blockAt(p);
      if (!b || b.getProperties().part !== "head") continue;
      if (!this.reg.beds[key(p)]) { this.reg.beds[key(p)] = { x: p.x, y: p.y, z: p.z, color: b.name.replace(/_bed$/, ""), owner: null }; added++; }
    }
    // forget beds that were broken
    for (const [k, v] of Object.entries(this.reg.beds)) {
      if (Math.hypot(v.x - bot.entity.position.x, v.z - bot.entity.position.z) > radius - 2) continue;
      const b = bot.blockAt(new Vec3(v.x, v.y, v.z));
      if (b && !b.name.endsWith("_bed")) delete this.reg.beds[k];
    }
    if (added) this.save();
    return added;
  }

  // villagers keep the bed their brain remembers, unless a human took it
  syncVillagers(villagers) {
    let changed = false;
    for (const v of villagers) {
      if (!v.home) continue;
      // one bed per villager: release any other bed still recorded under their name
      for (const b of this.all()) if (b.owner?.kind === "villager" && (b.owner.uuid === v.uuid || b.owner.name === v.name) && key(b) !== key(v.home)) { b.owner = null; changed = true; }
      let bed = this.at(v.home);
      if (!bed) { bed = this.reg.beds[key(v.home)] = { ...v.home, owner: null }; changed = true; }
      if (bed.owner?.kind === "human" || bed.owner?.kind === "npc") continue;
      if (bed.owner?.kind !== "villager" || bed.owner.name !== v.name) { bed.owner = { kind: "villager", name: v.name, uuid: v.uuid }; changed = true; }
    }
    if (changed) this.save();
  }

  ownedBy(name) { return this.all().find((b) => b.owner?.name === name) ?? null; }

  // NPC bed: its own if still valid, else the nearest free bed near home
  forNpc(name, home, radius = 20) {
    const mine = this.ownedBy(name);
    if (mine) return mine;
    const own = `${String(name).toLowerCase()} house`;
    const free = this.all().filter((b) => !b.owner && !b.outdoor && (b.house === own || (!b.house && Math.abs(b.x - home.x) + Math.abs(b.z - home.z) <= radius)) && Math.abs(b.y - home.y) <= 12)
      .sort((a, b) => Math.abs(a.x - home.x) + Math.abs(a.z - home.z) - (Math.abs(b.x - home.x) + Math.abs(b.z - home.z)))[0];
    if (!free) return null;
    free.owner = { kind: "npc", name };
    this.save();
    return free;
  }
  claim(p, owner) {
    const b = this.at(p) ?? (this.reg.beds[key(p)] = { x: p.x, y: p.y, z: p.z, owner: null });
    b.owner = owner;
    this.save();
    return b;
  }
  release(name) { for (const b of this.all()) if (b.owner?.name === name) b.owner = null; this.save(); }

  // Where is each human sleeping right now? Returns the NPCs/villagers who just lost their bed.
  async watchHumans(humans) {
    const displaced = [];
    for (const h of humans) {
      const r = await rcon(`data get entity ${h}`);
      if (!r) continue;
      const m = r.match(/sleeping_pos: \[I; (-?\d+), (-?\d+), (-?\d+)\]/) ?? r.match(/SleepingX: (-?\d+), SleepingY: (-?\d+), SleepingZ: (-?\d+)/);
      if (!m) continue;
      const p = { x: +m[1], y: +m[2], z: +m[3] };
      const bed = this.at(p) ?? (this.reg.beds[key(p)] = { ...p, owner: null });
      if (bed.owner?.kind === "human" && bed.owner.name === h) continue;
      // a human has one bed: release any older one
      for (const b of this.all()) if (b !== bed && b.owner?.kind === "human" && b.owner.name === h) b.owner = null;
      const prev = bed.owner;
      bed.owner = { kind: "human", name: h };
      this.reg.events = [...(this.reg.events ?? []), { at: new Date().toISOString(), human: h, bed: key(bed), took: prev?.name ?? null }].slice(-40);
      this.save();
      log("beds", `${h} sleeps at ${key(bed)}${prev ? ` (was ${prev.kind} ${prev.name}'s)` : ""}`);
      if (prev && prev.kind !== "human") displaced.push({ ...prev, bed, human: h });
    }
    return displaced;
  }

  summary() {
    const by = { human: [], npc: [], villager: [] };
    for (const b of this.all()) if (b.owner) by[b.owner.kind]?.push(`${b.owner.name} (${b.x} ${b.y} ${b.z})`);
    const free = this.all().filter((b) => !b.owner).length;
    return `Beds: humans ${by.human.join(", ") || "none recorded"}; NPCs ${by.npc.join(", ") || "none recorded"}; ${by.villager.length} villager beds; ${free} free.`;
  }

  // Dedicated daily check: ensures every villager has a unique bed and strictly protects player & NPC beds
  // A spot for a new bed inside a real house near `pos`. get(x,y,z) -> block name. Tries the house the villager already
  // belongs to, then the nearest houses that already have a bed (the bed marks the inside of the house).
  newBedSpot(get, pos, houseName = null) {
    const houses = new Map();
    for (const b of this.all()) if (b.house && /house|dortoir|dorm|floor \d/.test(b.house) && !NOT_A_HOUSE.test(b.house) && !houses.has(b.house)) houses.set(b.house, b);
    const order = [...houses.entries()].sort(([n1, a], [n2, b]) => (n2 === houseName) - (n1 === houseName) || (Math.hypot(a.x - pos.x, a.z - pos.z) - Math.hypot(b.x - pos.x, b.z - pos.z)));
    for (const [name, b] of order.slice(0, 8)) {
      const spot = floorplan.bedSpot(get, b, { near: b });
      if (spot) return { ...spot, house: name };
    }
    return null;
  }

  async dailyBedCheck(villagers, protectedBeds = [], get = null) {
    let evicted = 0, assigned = 0, placed = 0;
    const protectedKeys = new Set(protectedBeds.map((p) => key(p)));

    // Ensure human and NPC beds are permanently registered as protected
    for (const hb of this.all().filter((b) => b.owner?.kind === "human")) protectedKeys.add(key(hb));
    for (const nb of this.all().filter((b) => b.owner?.kind === "npc")) protectedKeys.add(key(nb));

    const usedBedKeys = new Set(protectedKeys);

    for (const v of villagers) {
      if (!v.uuid || v.status === "gone") continue;

      let currentHomeKey = v.home ? key(v.home) : null;

      // Anti-Squatting: If a villager has claimed a protected player or NPC bed, evict them immediately!
      if (currentHomeKey && protectedKeys.has(currentHomeKey)) {
        await rcon(`data remove entity ${v.uuid} Brain.memories."minecraft:home"`);
        await rcon(`execute at @e[type=villager,nbt={UUID:${v.uuid}}] run tp @s ~2 ~ ~`);
        log("beds", `EVICTED squatter ${v.name} from protected bed at ${currentHomeKey}!`);
        v.home = null;
        v.assignedBed = null;
        currentHomeKey = null;
        evicted++;
      }

      // De-duplication: If two villagers share the exact same bed, reassign the second
      if (currentHomeKey && usedBedKeys.has(currentHomeKey)) {
        log("beds", `Duplicate bed detected: ${v.name} shares ${currentHomeKey}, re-assigning...`);
        v.home = null;
        v.assignedBed = null;
        currentHomeKey = null;
      }

      if (currentHomeKey) {
        usedBedKeys.add(currentHomeKey);
        let b = this.at(v.home) ?? (this.reg.beds[currentHomeKey] = { ...v.home, owner: null });
        if (b.owner?.kind !== "human" && b.owner?.kind !== "npc") {
          b.owner = { kind: "villager", name: v.name, uuid: v.uuid };
        }
        continue;
      }

      // Villager has no bed: find an unowned bed near their workplace or auto-place one!
      const targetPos = v.jobSite || v.last || { x: 0, y: 69, z: 0 };
      const free = this.all().filter((b) => !b.owner && !b.outdoor && !usedBedKeys.has(key(b)) && Math.abs(b.x - targetPos.x) + Math.abs(b.z - targetPos.z) <= 32)
        .sort((a, b) => (Math.abs(a.x - targetPos.x) + Math.abs(a.z - targetPos.z)) - (Math.abs(b.x - targetPos.x) + Math.abs(b.z - targetPos.z)))[0];

      if (free) {
        v.assignedBed = { x: free.x, y: free.y, z: free.z };
        v.home = v.assignedBed;
        free.owner = { kind: "villager", name: v.name, uuid: v.uuid };
        usedBedKeys.add(key(free));
        await rcon(`data merge entity ${v.uuid} {Brain:{memories:{"minecraft:home":{value:{pos:[I;${free.x},${free.y},${free.z}],dimension:"minecraft:overworld"}}}}}`);
        assigned++;
      } else {
        // never next to where the villager happens to stand (that put beds on the streets): inside a house or nothing
        const spot = get ? this.newBedSpot(get, targetPos, NOT_A_HOUSE.test(v.house ?? "") ? null : v.house) : null;
        if (!spot) { log("beds", `no room for a bed for ${v.name} in any house nearby - the town needs another house`); continue; }
        if (spot) {
          await rcon(`setblock ${spot.foot.x} ${spot.foot.y} ${spot.foot.z} minecraft:red_bed[facing=${spot.facing},part=foot] replace`);
          await rcon(`setblock ${spot.head.x} ${spot.head.y} ${spot.head.z} minecraft:red_bed[facing=${spot.facing},part=head] replace`);
          v.assignedBed = spot.head;
          v.home = spot.head;
          const newBed = (this.reg.beds[key(spot.head)] = { ...spot.head, color: "red", house: spot.house, owner: { kind: "villager", name: v.name, uuid: v.uuid } });
          v.house = spot.house;
          log("beds", `new bed for ${v.name} inside ${spot.house} at ${key(spot.head)}`);
          usedBedKeys.add(key(newBed));
          await rcon(`data merge entity ${v.uuid} {Brain:{memories:{"minecraft:home":{value:{pos:[I;${spot.head.x},${spot.head.y},${spot.head.z}],dimension:"minecraft:overworld"}}}}}`);
          placed++;
          assigned++;
        }
      }
    }

    this.save();
    const report = { evicted, assigned, placed, totalBeds: this.all().length, protected: protectedKeys.size };
    log("beds", `Daily bed check complete:`, JSON.stringify(report));
    return report;
  }

  // Recovers the NPC's designated house bed from any squatting villager
  recoverBed(name, homePos) {
    let mine = this.ownedBy(name);
    if (!mine && homePos) {
      // Find the closest bed to home
      const near = this.all().filter((b) => Math.hypot(b.x - homePos.x, b.z - homePos.z) <= 12 && Math.abs(b.y - homePos.y) <= 8)
        .sort((a, b) => Math.hypot(a.x - homePos.x, a.z - homePos.z) - Math.hypot(b.x - homePos.x, b.z - homePos.z))[0];
      if (near && near.owner?.kind !== "human") {
        near.owner = { kind: "npc", name };
        this.save();
        mine = near;
      }
    }
    return mine;
  }
}

module.exports = { Beds };
