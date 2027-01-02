// Subsystem module for NPC behaviors
const path = require("path");
const { Vec3 } = require("vec3");
const { goals } = require("mineflayer-pathfinder");
const { log, sleep, withTimeout, rcon, locate, chatLLM, webSearch, webFetch, readJSON, writeJSON } = require("../core");
const { viewOf, areaReport, dir } = require("../perception");
const crafting = require("../crafting");
const gates = require("../gates");
const store = require("../storehouse");
const { FURNITURE } = require("./furniture");
const { getContext } = require("../context");
const { minutesIn } = require("./chores");
const { WAITING } = require("../approval");
const { refuse } = require("./speech");
const { labelOf } = require("./actiontext");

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


const LEDGER = new Set(["gate", "mine", "break", "lightningrods", "mapinside"
  , "schematic", "fish", "fishing", "helpkid", "mentor", "childcare"
  , "training", "review", "social", "advice", "news", "path", "reroute", "move"
  , "undo", "signposts", "repair", "animal", "carts", "maintenance"
  , "makelabels", "harvest", "feed", "collect", "rename", "labels", "build"
  , "design", "plant", "lights", "mural", "decorate", "farm", "garden"
  , "animals", "tame", "kindness", "learn", "improve", "villagers", "craft"
  , "bake", "rounds", "storehouse", "remap", "play", "report", "goto", "come"
  , "tp", "tpto", "lead", "follow", "emote", "look", "stock", "give"
  , "recoverbed", "penmaintenance", "recoverbees", "relabel", "topath", "event"
  , "ops"]);

// Jobs that log what they did themselves, and nothing when there was
// nothing to do; and the to-dos that are exactly the command of one.
const BARE = ["smelt", "penpatrol", "shopping", "cook", "wardrobe"];
const OWN_LOG = new Set([...BARE, "furnish", "outfit"]);
const PIECES = Object.keys(FURNITURE).join("|").replace(/_/g, "[_ ]");
const OWN_LOG_COMMAND = new RegExp(`^(${BARE.join("|")}`
  + `|outfit (armor|everyday)|furnish (${PIECES}))$`, "i");

// Logs what an NPC did as a job of the type, if anything, and returns it.
function logDone(npc, type, done) {
  if (done) {
    D.team.addWork({ by: npc.name, type, label: done, status: "done" });
  }
  return done;
}

// work that an NPC logs while it walks to a job, which is not the job
const ON_THE_WAY = new Set(["footpath", "rescue"]);

// Marks what the NPC called name logged after the entry last, or at all if
// there is none, as work for the to-do with the id todo. Work ON_THE_WAY is
// left out. Returns whether there was any.
function claimWork(name, todo, last) {
  const { entries } = D.team.work;
  const own = entries.slice(entries.lastIndexOf(last) + 1).filter((entry) =>
    entry.by === name && !ON_THE_WAY.has(entry.type));
  for (const entry of own) entry.todo = todo;
  return own.length > 0;
}

// Returns which of villagers ({ uuid }) has which workstation in memory
// ("job_site" or "potential_job_site"): a Map of "x,y,z" to villager. One
// that is not loaded is left out. Returns null when the server does not
// answer for one of them.
async function jobSites(villagers, memory) {
  const owners = new Map();
  for (const villager of villagers) {
    const reply = await rcon(`data get entity ${villager.uuid} ` +
      `Brain.memories."minecraft:${memory}".value.pos`);
    if (!/entity data: |^Found no elements|^No entity/.test(reply)) return null;
    const match = reply.match(/\[I; (-?\d+), (-?\d+), (-?\d+)\]/);
    if (match) owners.set(match.slice(1).join(","), villager);
  }
  return owners;
}

// Returns the "x,y,z" of every workstation that a loaded villager works
// at or is walking to, or null when the villagers could not be counted.
async function claimedNow() {
  const uuids = await D.villagers.allUuids();
  if (!uuids) return null;
  const villagers = uuids.map((uuid) => ({ uuid }));
  const working = await jobSites(villagers, "job_site");
  const walking = await jobSites(villagers, "potential_job_site");
  return working && walking && [...working.keys(), ...walking.keys()];
}

// Returns block's id with its properties, as setblock takes it.
function stateOf(block) {
  const properties = Object.entries(block.getProperties())
    .map(([key, value]) => `${key}=${value}`);
  return `minecraft:${block.name}` +
    (properties.length ? `[${properties.join(",")}]` : "");
}

const EXTRA = {
  // operator/admin.json: make a raised structure (a stair, a ramp, a walkway) safe by the town's rules: 2-high fences
  // with no openings wherever its walking surface has a drop of 2 or more (lib/railings.js), lanterns on top of the rail
  // instead of in it, and pillars under it so no part hangs more than 3 blocks from a support (lib/supports.js).
  // t: {x1,x2,z1,z2,y1,y2} the structure's box; t.fence, t.pillar blocks.
  // A raised rail column stands on a stone_bricks base where that cell is
  // air and out of a lower walkway's head room (lib/railings.js). Rails,
  // their bases and pillars become fixtures.
  async secure(t) {
    const { railColumns } = require("../railings");
    const { pillarColumns } = require("../supports");
    const fixtures = require("../fixtures");
    const fence = `minecraft:${t.fence ?? "oak_fence"}`;
    const base = "minecraft:stone_bricks";
    const pillar = `minecraft:${t.pillar ?? "oak_log"}`;
    const RAIL = /_fence$|_fence_gate$|lantern|torch|_wall$|chain/;
    const PASS = /^(air|cave_air|light|short_grass|tall_grass)$/;
    await rcon(`tp ${this.name} ${Math.round((t.x1 + t.x2) / 2)} ${t.y2 + 3} ${Math.round((t.z1 + t.z2) / 2)}`);
    await this.settle?.(); await sleep(2000);
    const at = (x, y, z) => D.team.blockAt(x, y, z);
    const solidAt = (x, y, z) => { const b = at(x, y, z); return !!b && !PASS.test(b.name) && !RAIL.test(b.name); };
    const groundAt = (x, z, below = t.y1 + 2) => { for (let y = below; y >= t.y1 - 12; y--) if (solidAt(x, y, z)) return y; return t.y1 - 12; };
    // the walking surface: the top block of each column made of the structure's material (t.material, a regex), and
    // under it the structure's lowest block in that column and the ground below
    const mat = new RegExp(`^(${t.material ?? "oak_planks|oak_stairs|oak_slab"})$`);
    const surface = new Map(), under = new Map();
    for (let x = t.x1; x <= t.x2; x++) for (let z = t.z1; z <= t.z2; z++) {
      let top = null;
      for (let y = t.y2; y >= t.y1; y--) if (solidAt(x, y, z)) { top = y; break; }
      if (top === null || !mat.test(at(x, top, z).name)) continue;
      let low = top; while (low - 1 >= t.y1 && mat.test(at(x, low - 1, z)?.name ?? "")) low--;
      surface.set(`${x},${z}`, top); under.set(`${x},${z}`, { x, z, under: low, ground: groundAt(x, z, low - 1) });
    }
    const kept = [];
    let fences = 0, bases = 0, lanterns = 0, pillars = 0;
    // rails: clear lanterns out of the rail, then fence, then the lanterns on top
    const relight = [];
    for (const c of railColumns(surface, (x, z) => groundAt(x, z, t.y2))) {
      const put = c.base === null ? null
        : await rcon(`setblock ${c.x} ${c.base} ${c.z} ${base} keep`);
      if (put?.includes("Changed")) {
        bases++;
        kept.push({ x: c.x, y: c.base, z: c.z, block: base,
          what: `${t.label ?? "raised walkway"} railing base` });
      }
      for (let y = c.from; y <= c.to; y++) {
        const b = at(c.x, y, c.z);
        if (b && /lantern|torch/.test(b.name)) { relight.push({ x: c.x, z: c.z, y: c.to + 1 }); await rcon(`setblock ${c.x} ${y} ${c.z} minecraft:air`); }
        if (b && !PASS.test(b.name) && !/lantern|torch|_fence$/.test(b.name)) continue;   // never replace the structure itself
        if ((await rcon(`setblock ${c.x} ${y} ${c.z} ${fence} keep`))?.includes("Changed")) fences++;
        kept.push({ x: c.x, y, z: c.z, block: fence, what: `${t.label ?? "raised walkway"} railing` });
      }
    }
    for (const l of relight) {
      if ((await rcon(`setblock ${l.x} ${l.y} ${l.z} minecraft:lantern keep`))?.includes("Changed")) lanterns++;
      kept.push({ ...l, block: "minecraft:lantern", what: `${t.label ?? "raised walkway"} light` });
    }
    // pillars
    const cols = [...under.values()];
    const supported = cols.filter((c) => c.under - c.ground <= 2);
    for (const p of pillarColumns(cols.filter((c) => c.under - c.ground > 2), supported, t.spacing ?? 4)) {
      const c = under.get(`${p.x},${p.z}`);
      for (let y = c.ground + 1; y < c.under; y++) {
        if ((await rcon(`setblock ${p.x} ${y} ${p.z} ${pillar} keep`))?.includes("Changed")) pillars++;
        kept.push({ x: p.x, y, z: p.z, block: pillar, what: `${t.label ?? "raised walkway"} pillar` });
      }
    }
    await fixtures.add(kept);
    const msg = `${t.label ?? "structure"} secured: `
      + `${surface.size} walking columns, ${fences} fence blocks, `
      + `${bases} rail bases, ${lanterns} lanterns moved on top of the rail, `
      + `${pillars} pillar blocks`;
    log(this.name, msg);
    return msg;
  },
  // operator/admin.json: clear workstations out of water and out of the given zones ([{x1,x2,z1,z2}], e.g. a fountain).
  // A station nobody works at is removed; one a villager works at is set up again at that villager's home
  // (lib/stations.js) and the villager is taken there. Writes an undo file to backups/.
  // One whose villager was not found stays, unless that villager was replaced.
  async drystations(t) {
    const stations = require("../stations");
    const NAMES = /^(composter|lectern|barrel|blast_furnace|smoker|brewing_stand|cartography_table|fletching_table|grindstone|loom|smithing_table|stonecutter|cauldron|water_cauldron)$/;
    const is = async (what, x, y, z) => /passed/i.test((await rcon(`execute if block ${x} ${y} ${z} ${what}`)) ?? "");
    const zones = Array.isArray(t.zones) ? t.zones : [];
    const y1 = t.y1 ?? 64, y2 = t.y2 ?? 75;
    const known = D.villagers.knownSites();
    const owners = await jobSites(D.villagers.list()
      .filter((villager) => villager.status !== "gone"), "job_site");
    if (!owners) return "stations: left all, the villagers were not counted";
    const undo = [], moved = [], removed = [], stuck = [];
    for (const zn of zones) {
      await rcon(`tp ${this.name} ${Math.round((zn.x1 + zn.x2) / 2)} ${y2 + 4} ${Math.round((zn.z1 + zn.z2) / 2)}`);
      await this.settle?.(); await sleep(1500);
      for (let x = zn.x1; x <= zn.x2; x++) for (let z = zn.z1; z <= zn.z2; z++) for (let y = y1; y <= y2; y++) {
        const b = D.team.blockAt(x, y, z);
        if (!b || !NAMES.test(b.name)) continue;
        const state = stateOf(b);
        const owner = owners.get(`${x},${y},${z}`);
        if (owner) {
          const bed = owner.assignedBed ?? owner.home;
          const spot = bed && await stations.stationSpot(bed, is);
          if (!spot) { stuck.push(`${owner.name}'s ${b.name} at ${x} ${y} ${z} (no dry spot at home)`); continue; }
          await rcon(`setblock ${spot.x} ${spot.y} ${spot.z} minecraft:${b.name} keep`);
          undo.push(`setblock ${spot.x} ${spot.y} ${spot.z} minecraft:air`);
          await rcon(`setblock ${x} ${y} ${z} minecraft:air`);
          await rcon(`tp ${owner.uuid} ${spot.stand.x + 0.5} ${spot.stand.y} ${spot.stand.z + 0.5}`);
          moved.push(`${owner.name}'s ${b.name} to ${spot.x} ${spot.y} ${spot.z}`);
        } else if (known.has(`${x},${y},${z}`)) {
          stuck.push(`${b.name} at ${x} ${y} ${z} ` +
            "(its villager was not found)");
          continue;
        } else {
          await rcon(`setblock ${x} ${y} ${z} minecraft:air`);
          removed.push(`${b.name} ${x} ${y} ${z}`);
        }
        undo.push(`setblock ${x} ${y} ${z} ${state}`);
      }
    }
    if (undo.length) require("fs").writeFileSync(path.join(__dirname, "..", "..", "backups", `stations_UNDO_${new Date().toISOString().slice(0, 19).replace(/:/g, "")}.txt`), undo.reverse().join("\n") + "\n");
    const msg = `stations: moved ${moved.length} home (${moved.join("; ") || "-"}), removed ${removed.length} that nobody works at${stuck.length ? `; left: ${stuck.join("; ")}` : ""}`;
    log(this.name, msg);
    return msg;
  },
  // operator/admin.json: put spare workstations into the storehouse:
  // stations is a list of [x, y, z] the player agreed to. Each is checked
  // again, and one that is in use, holds something or has something
  // attached stays (lib/stations.js). The undo file sets the blocks back;
  // it does not take the stored ones out again.
  async tidystations({ stations }) {
    const { whyKept } = require("../stations");
    const list = Array.isArray(stations) ? stations : [];
    // the register knows the villagers that are not loaded
    const claims = D.villagers.knownSites();
    // the NPCs work at the storehouse's own stations
    for (const site of Object.values(D.behaviors.workshop)) {
      claims.add(site.join(","));
    }
    const now = new Date().toISOString().slice(0, 19).replace(/:/g, "");
    const undoFile = DATA(`backups/stations_UNDO_${now}.txt`);
    const kept = [];
    let stored = 0, checked = 0, counted = false;
    for (const [x, y, z] of list) {
      if (this.cancel) break;
      const at = `${x} ${y} ${z}`;
      if (!D.team.blockAt(x, y, z)) {
        await rcon(`tp ${this.name} ${x} ${y + 6} ${z}`);
        await this.settle();
        await sleep(1500);
        // going there loads villagers too
        counted = false;
      }
      if (!counted) {
        const sites = await claimedNow();
        if (!sites) { kept.push("the rest: villagers not counted"); break; }
        for (const site of sites) claims.add(site);
        counted = true;
      }
      checked++;
      const block = D.team.blockAt(x, y, z);
      if (!block) { kept.push(`${at}: not loaded`); continue; }
      const why = whyKept({ name: block.name,
        properties: block.getProperties(),
        data: await rcon(`data get block ${at}`),
        near: [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1],
          [0, 0, -1]].map(([dx, dy, dz]) =>
          D.team.blockAt(x + dx, y + dy, z + dz)?.name ?? null),
        claimed: claims.has(`${x},${y},${z}`) });
      if (why) { kept.push(`${block.name} ${at}: ${why}`); continue; }
      if (!(await D.inventory.deposit(block.name, 1))) {
        kept.push(`${block.name} ${at}: the storehouse is full`);
        continue;
      }
      if (!/Changed/.test(await rcon(`setblock ${at} minecraft:air`))) {
        await D.inventory.withdraw(block.name, 1);
        kept.push(`${block.name} ${at}: it could not be taken away`);
        continue;
      }
      stored++;
      // line by line, so that a crash loses none
      require("fs").appendFileSync(undoFile,
        `setblock ${at} ${stateOf(block)}\n`);
    }
    await D.inventory.refresh();
    const message = `stations: stored ${stored} of ${list.length}, ` +
      `checked ${checked}${kept.length ? `; left ${kept.join("; ")}` : ""}`;
    log(this.name, message);
    return message;
  },
  // operator/admin.json: turn the town's doors the way lib/doorrules.js says (facing in, double doors swinging apart),
  // and record the new states in doors.json so the door repair round keeps them. The outside is the side with the door
  // label, else the side with open sky; a door with sky (or roof) on both sides is left as it is.
  async fixdoors(t) {
    const R = require("../doorrules");
    const { updateJSON } = require("../core");
    const file = path.join(__dirname, "..", "..", "doors.json");
    const doors = readJSON(file, { doors: [] }).doors;
    const outOf = new Map(D.labels.data.labels.filter((l) => l.door && l.out).map((l) => [l.door.join(","), l.out]));
    const solid = (b) => !!b && b.boundingBox === "block";
    const roofed = (x, y, z) => { for (let k = 2; k <= 8; k++) if (solid(D.team.blockAt(x, y + k, z))) return true; return false; };
    const changed = [], undo = [];
    let skipped = 0, unloaded = 0;
    for (const d of doors) {
      if (this.cancel) break;
      let b = D.team.blockAt(d.x, d.y, d.z);
      if (!b) {
        await this.hopToGround(d.x, d.z);
        await this.settle?.();
        await sleep(1500);
        b = D.team.blockAt(d.x, d.y, d.z);
      }
      if (!b) { unloaded++; continue; }
      if (!/_door$/.test(b.name) || b.getProperties().half !== "lower") { skipped++; continue; }
      const p = b.getProperties();
      const [fx, fz] = R.FACE[p.facing];
      let out = outOf.get(`${d.x},${d.y},${d.z}`);
      if (!out) {
        const a = roofed(d.x + fx * 2, d.y, d.z + fz * 2), c = roofed(d.x - fx * 2, d.y, d.z - fz * 2);
        if (a === c) { skipped++; continue; }
        out = a ? R.OPPOSITE[p.facing] : p.facing;
      }
      const facing = R.inward(out);
      // the other half of a double door: a door beside this one along the wall, turned the same way
      const [lx, lz] = [fz, fx];
      const partner = [[lx, lz], [-lx, -lz]].map(([a, c]) => D.team.blockAt(d.x + a, d.y, d.z + c))
        .find((n) => n && /_door$/.test(n.name) && n.getProperties().half === "lower" && (R.FACE[n.getProperties().facing][0] === 0) === (fx === 0));
      // this door, and the other half of a double door with it (it may have no label or sky test of its own)
      for (const [door, other] of [[b, partner], [partner, b]]) {
        if (!door) continue;
        const q = door.getProperties(), pos = door.position;
        const hinge = R.hingeFor(facing, pos, other ? other.position : null, R.hingeSide(q.facing, q.hinge));
        if (facing === q.facing && hinge === q.hinge) continue;
        const lower = `minecraft:${door.name}[facing=${facing},half=lower,hinge=${hinge},open=false,powered=false]`;
        const upper = lower.replace("half=lower", "half=upper");
        undo.push(`setblock ${pos.x} ${pos.y} ${pos.z} minecraft:${door.name}[facing=${q.facing},half=lower,hinge=${q.hinge},open=false,powered=false]`,
          `setblock ${pos.x} ${pos.y + 1} ${pos.z} minecraft:${door.name}[facing=${q.facing},half=upper,hinge=${q.hinge},open=false,powered=false]`);
        await rcon(`setblock ${pos.x} ${pos.y} ${pos.z} ${lower}`);
        await rcon(`setblock ${pos.x} ${pos.y + 1} ${pos.z} ${upper}`);
        changed.push({ key: `${pos.x},${pos.y},${pos.z}`, facing, lower, upper });
      }
    }
    if (changed.length) {
      const byKey = new Map(changed.map((c) => [c.key, c]));
      await updateJSON(file, { doors: [] }, (f) => { for (const d of f.doors) { const c = byKey.get(`${d.x},${d.y},${d.z}`); if (c) Object.assign(d, { facing: c.facing, lower: c.lower, upper: c.upper }); } });
      const fs = require("fs");
      fs.writeFileSync(path.join(__dirname, "..", "..", "backups", `doors_UNDO_${new Date().toISOString().slice(0, 19).replace(/:/g, "")}.txt`), undo.join("\n") + "\n");
    }
    const msg = `doors: turned ${changed.length} to face in and swing apart, left ${skipped} as they are${unloaded ? `, ${unloaded} not loaded` : ""}`;
    log(this.name, msg);
    return msg;
  },
  // Player-requested server commands, limited to a safe list. Only humans can ask (never another NPC).
  admin(t) { return this.admin(t); },
  recoverbed(t) { return this.recoverBedTask(); },
  mine(t) { return this.mineTrip(t); },
  // ACTION: break <x y z ...> - clear specific blocks at exact coordinates
  // with the right tool (mineflayer-collectblock), RCON setblock air as the
  // fallback (lib/npc/stewardship.js breakTask)
  break(t) { return this.breakTask(t); },
  // ACTION: gate <open | shut> <name>: works a city gate (lib/gates.js)
  async gate(task) {
    const { text } = task, known = D.behaviors.gates ?? [];
    const gate = gates.named(known, text);
    if (!gate) {
      return refuse(this, "Which gate? We have the "
        + `${known.map(({ name }) => name).join(", ")}.`);
    }
    const open = !/\b(shut|close)\b/i.test(text);
    const [x, y, z] = gates.buttonBeside(gate, this.bot.entity.position);
    await this.walkRoute({ x: x + 0.5, y, z: z + 0.5 });
    if (this.cancel) return "cancelled";
    const moved = await gates.setGate(this, gate, open);
    return this.say(`The ${gate.name} is ${moved ? "now" : "already"} `
      + `${open ? "open" : "shut"}.`);
  },
  lightningrods(t) { return this.lightningRods(); },
  patrol(t) { return this.nightPatrol({ max: Number(t.max) || 8 }); },
  // operator/admin.json only: bring back a registered villager by name (same job, house and bed, at its workplace)
  async respawnvillager(t) { const r = await D.villagers.respawn(String(t.text ?? "").trim(), t.why ?? "brought back by the operator"); return r ? `${r.name} the ${r.profession} is back at ${r.at.x} ${r.at.y} ${r.at.z}` : "nobody to bring back"; },
  mapinside(t) { return this.mapInside(t.text || t.arg || ""); },
  // operator/admin.json: give finished builds without a door a door, steps, lanterns, a door label and a path to the road
  // (builds from before buildBlueprint did this itself). t.ids limits it to some projects.
  async finishbuildings(t) {
    const want = Array.isArray(t.ids) ? new Set(t.ids.map(Number)) : null;
    const todo = D.works.data.projects.filter((p) => p.status === "done" && p.bbox && (want ? want.has(p.id) : !(p.doors?.length) && /building|decoration/.test(p.kind)));
    const done = [];
    for (const p of todo) {
      if (this.cancel) break;
      const b = p.bbox;
      await rcon(`tp ${this.name} ${Math.round((b.x1 + b.x2) / 2)} ${b.y1 + 12} ${b.z2 + 4}`);
      await this.settle();
      await sleep(3000);
      // every NPC's world view must hold these chunks before the door labels are worked out (D.team.blockAt)
      await this.walkRoute({ x: Math.round((b.x1 + b.x2) / 2) + 0.5, y: b.y1, z: b.z2 + 3.5 }, { noPaths: true }).catch(() => {});
      const r = await this.finishEntrance(b, p.label).catch((e) => { log(this.name, `${p.label}: entrance failed: ${e.message}`); return null; });
      if (!r?.doors) continue;
      const reg = await D.works.registerBuilding(this, { projectId: p.id, placeKey: p.places?.[0], title: p.label.replace(/\b[a-z]/g, (c) => c.toUpperCase()), bbox: b })
        .catch((e) => { log(this.name, `${p.label}: register failed: ${e.message}`); return null; });
      done.push(`#${p.id} ${p.label}: ${r.door ? "door added" : "door kept"}, ${r.steps} steps, ${r.lanterns} lanterns, ${reg?.labels ?? 0} labels, ${reg?.pathBlocks ?? 0} path blocks`);
    }
    log(this.name, `finished buildings: ${done.join(" | ") || "none needed it"}`);
    return `${done.length} buildings finished`;
  },
  async schematic(t) {
    const S = require("../schematics"), fp = require("../floorplan");
    const arg = String(t.text || t.arg || "list").trim();
    const [verb, ...rest] = arg.split(/\s+/);
    const what = rest.join(" ");
    if (/^find|search|browse$/i.test(verb)) {
      this.busy = { label: `browsing for ${what || "village house"} schematics` };
      const hits = (await S.find(what || "village house", 5)).filter((h) => h.url);
      if (!hits.length) {
        return refuse(this, "I couldn't reach the schematic sites right now.");
      }
      await this.say(`Found these ${what || "village house"} builds: ${hits.slice(0, 6).map((h, i) => `${i + 1}) ${h.title} - ${h.url}`).join("  ")}. Those sites only let a person download, so grab the .schem/.litematic/.nbt file and drop it in the bots' schematics/inbox folder, then tell me "schematic import".`);
      return `${hits.length} found`;
    }
    if (/^import$/i.test(verb)) {
      this.busy = { label: "importing schematics" };
      const res = /^https?:\/\//.test(what) ? [await S.importUrl(what).catch((e) => ({ name: what, error: e.message }))] : await S.importInbox();
      if (!res.length) {
        return refuse(this, `The inbox (${S.INBOX.replace("/app/", "")}) is `
          + "empty - drop .schem, .litematic, .nbt or .mcstructure files "
          + "there first.");
      }
      const told = res.map((entry) => {
        if (entry.error) {
          return `${entry.name}: couldn't import (${entry.error})`;
        }
        const careful = entry.problems.length
          ? ` - careful: ${entry.problems.slice(0, 2).join("; ")}` : "";
        return `${entry.name}: ${entry.size.join("x")}, `
          + `${entry.blocks} blocks, ${entry.floors} floor(s)${careful}. `
          + `Build it with "build ${entry.name}".`;
      }).join(" | ");
      const imported = res.filter((entry) => !entry.error).length;
      if (!imported) return refuse(this, told);
      await this.say(told);
      return `${imported} imported`;
    }
    if (/^check$/i.test(verb)) {
      const m = S.list().find((x) => x.name === what.toLowerCase().replace(/\s+/g, "_")) ?? S.list().find((x) => x.name.includes(what.toLowerCase().replace(/\s+/g, "_")));
      const plan = m ? null : fp.load(what);
      if (!m && !plan) {
        return refuse(this,
          `I have no blueprint or floor plan called "${what}".`);
      }
      return this.say(m ? `${m.name} (${m.style}, from ${m.source}): `
        + `${m.size.join("x")}, ${m.blocks} blocks. ${m.floorPlan}`
        : fp.summary(plan, plan.name));
    }
    const all = S.list().filter((x) => !what || x.name.includes(what.toLowerCase().replace(/\s+/g, "_")) || String(x.style).includes(what.toLowerCase()));
    const groups = {};
    for (const x of all) (groups[x.style] ??= []).push(x.name);
    return this.say(all.length ? `Ready-made blueprints (${all.length}): ${Object.entries(groups).map(([k, v]) => `${k}: ${v.slice(0, 12).join(", ")}${v.length > 12 ? ` +${v.length - 12} more` : ""}`).join(" | ")}` : "No imported blueprints yet.");
  },
  fish(t) {
    this.busy = { label: "fishing at the harbor pier" };
    return this.goFishing(minutesIn(t.text));
  },
  helpkid(t) { this.busy = { label: `looking after baby villager ${t.villager || "kid"}` }; return this.careForKid(t); },
  relax(t) { return this.leisure(t); },
  meal(task) { return this.eatMeal(task.text); },
  leisure(t) { return this.leisure(t); },
  nation(t) { return this.say(D.nation ? D.nation.dashboard() : "No nation dashboard yet."); },
  lessons(t) { const s = D.lessons?.summary(6); return this.say(s ? `What we learned from our mistakes:\n${s}` : "No lessons yet - nothing has gone wrong worth remembering!"); },
  farm() {
    this.busy = { label: "tending crops, fertilizing and harvesting" };
    return this.farmCare(true);
  },
  kitchen(t) { this.busy = { label: "kitchen duty at La Cuisine Française" }; return this.kitchenDuty(); },
  penmaintenance(t) { this.busy = { label: "repairing animal pens and catching escaped animals" }; return this.penCare(); },
  mentor(t) { this.busy = { label: `helping ${t.villager || "a villager"} level up` }; return this.mentorVillager(t); },
  learn(t) { const topic = t.text || t.arg; this.busy = { label: `studying ${topic || "new skill"}` }; return this.learnSkill(topic); },
  recoverbees(t) { return this.recoverBeesTask(); },
  maintenance(t) { this.busy = { label: "repairing paths, doors and door labels" }; return this.maintenance(t); },
  path(t) { return this.pathTask(t); },
  reroute(t) { return this.rerouteTask(t); },
  move(t) { return this.moveTask(t); },
  undo(t) { return this.undoTask(t); },
  todo(t) { return t.item ? this.workTodo(D.todo.get(t.item)) : this.todoTask(t); },
  todocheck(t) { return this.todoCheck(t); },
  review(t) { return this.review(t); },
  async ops(t) {
    if (this.name !== D.behaviors.roles?.boss) return this.say(`Only ${D.behaviors.roles?.boss} can run operations.`);
    const out = await D.ops.run(this.name, t.text, { confirmed: !!t.confirmed });
    if (out === "NEEDS_CONFIRMATION") { this.pending ??= {}; this.pending[t.player] = { task: { ...t, type: "ops" }, at: Date.now() }; return this.say("That will restart all of us bots for about a minute. Should I do it? Say yes or no."); }
    return this.say(out.replace(/\n/g, " | ").slice(0, 700));
  },
  // A random social visit: walk over to a player, say hi, dance a little, chat about what they're looking at, then leave.
  social(t) { return this.social(t); },
  welcome(task) { return this.welcome(task); },
  advice(t) { return this.advice(t); },
  pathfix(t) { return this.fixPath(t); },
  guard() { return this.directGuard(); },
  townaudit() { return this.auditTown(); },
  keepstock() { return this.keepStock(); },
  supplies() { return this.assignSupplies(); },
  improverules() {
    this.busy = { label: "looking for better rules" };
    return D.mayorHelp.improveRules(this);
  },
  refill(task) { return this.refill(task); },
  // asks the mayor how to solve what this NPC cannot
  async askmayor(task) {
    this.busy = { label: "asking the mayor for help" };
    return await D.mayorHelp.ask({ npc: this, problem: task.text })
      ?? this.say("The mayor has no answer for me right now.");
  },
  free(task) { return this.freeStuck(task); },
  furnish(task) {
    this.busy = { label: "furnishing my house" };
    return this.furnish(String(task.text ?? "").trim().toLowerCase()
      .replace(/^(an?|the|my) /, "").replace(/ /g, "_"));
  },
  async wardrobe() {
    this.busy = { label: "putting my gear away at home" };
    const done = await this.wardrobe();
    log(this.name, `wardrobe: ${done ?? "nothing is missing"}`);
    return done;
  },
  async shopping() {
    return logDone(this, "shopping", await this.shopForPantry());
  },
  async cook() { return logDone(this, "cook", await this.cookAhead()); },
  outfit(task) {
    this.busy = { label: "changing my outfit" };
    const text = String(task.text ?? "");
    return this.outfit(/everyday|normal|casual|\boff\b/i.test(text) ? false
      : /armou?r|guard/i.test(text) ? true : undefined);
  },
  smelt() {
    this.busy = { label: "smelting iron" };
    return this.smeltIron();
  },
  expand() { return this.expandCity(); },
  strays() { return this.strayBlocks(); },
  news(t) { return this.news(t); },
  signposts(t) { this.busy = { label: "updating street names and signposts" }; return D.works.refreshStreets({}).then((s) => D.works.refreshSignposts().then((r) => this.say(`Street signs: ${s.total} streets (${s.named.length} newly named). Direction signposts at ${r.posts} intersections.`))); },
  repair(t) { this.busy = { label: "repairing doors, paths and labels" }; return this.maintenance(t); },
  animal(t) { this.busy = { label: `looking after an animal for ${t.player}` }; return this.animalAction(t); },
  carts(t) { this.busy = { label: "clearing empty minecarts off the tracks" }; return this.cleanCarts(t); },
  relabel(t) { this.busy = { label: "putting up door labels" }; return this.makeLabels(); },
  makelabels(t) { this.busy = { label: "putting up door labels" }; return this.makeLabels(); },
  topath(t) { return this.topath(t); },
  harvest(t) { this.busy = { label: `harvesting ${t.text || "crops"}` }; return this.harvestCrop(t.arg); },
  feed(t) { this.busy = { label: `feeding the ${t.text || "animals"}` }; return this.feedAnimals(t.arg); },
  collect(t) { this.busy = { label: `collecting ${t.text}` }; return this.collectProduce(t.text); },
  rename(t) { return this.renameThing(t.text); },
  // Structure atlas (lib/structures.js): list / about <name> / found <what> (where the player stands) / discover
  async structures(t) {
    const A = D.structures;
    if (!A) return this.say("I don't have the structure atlas loaded.");
    const arg = String(t.text ?? "").trim(), [verb, ...rest] = arg.split(/\s+/), what = rest.join(" ");
    if (/^(about|info|what)$/i.test(verb)) {
      const s = A.find(what);
      if (!s) return this.say(`I don't know a place called "${what}" yet.`);
      await this.say(A.line(s));
      return `told about ${s.name}`;
    }
    if (/^(found|discovered|here)$/i.test(verb)) {
      const p = D.team.snapshot.players[t.player] ?? this.bot.entity?.position;
      if (!p) return this.say("I can't tell where you are right now.");
      const guess = (A.find(what)?.id) ?? (/village|town/i.test(what) ? "minecraft:village_plains" : /outpost|pillager/i.test(what) ? "minecraft:pillager_outpost" : /chamber|trial/i.test(what) ? "minecraft:trial_chambers" : /mine/i.test(what) ? "minecraft:mineshaft" : /temple|pyramid/i.test(what) ? "minecraft:desert_pyramid" : /dungeon|crypt|spawner/i.test(what) ? "minecraft:monster_room" : `found:${what.toLowerCase().replace(/[^a-z0-9]+/g, "_") || "ruin"}`);
      const s = A.add({ id: guess, x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), name: what ? what.replace(/\b\w/g, (c) => c.toUpperCase()) : null, source: "seen", by: t.player ?? this.name });
      await this.say(`Added to the atlas: ${A.line(s)}`);
      return `recorded ${s.name}`;
    }
    if (/^discover$/i.test(verb)) {
      this.busy = { label: "asking the cartographers about new structures" };
      const n = await A.discover();
      await this.say(n ? `The cartographers found ${n} new place(s). ${A.describe(3)}` : "No new structures nearby that we don't already know.");
      return `discovered ${n}`;
    }
    const list = [...A.all()].sort((a, b) => A.info(b).value - A.info(a).value || a.visited.length - b.visited.length).slice(0, 6);
    await this.say(`Best adventures from our atlas (${A.all().length} places): ${list.map((s) => `${s.name} at ${s.x} ${s.z} (${A.info(s).kind}${s.visited.length ? ", visited" : ""})`).join("; ")}. Ask me "about <name>" or tell me to lead you there.`);
    return `listed ${list.length} structures`;
  },
  labels(t) { this.busy = { label: "fixing the door labels" }; return D.labels.rebuild().then((r) => this.say(`Checked ${r.checked} door labels and rebuilt ${r.rebuilt}.`).then(() => `rebuilt ${r.rebuilt} labels`)); },
  give(t) { this.busy = { label: `bringing ${t.text} to ${t.player}` }; return this.giveFromStore(t); },
  come(t) { this.busy = { label: `coming to ${t.player}` }; this.offPathSince = Date.now(); return this.comeToPlayer(t.player); },
  tp(t) { this.busy = { label: `teleporting to ${t.player}` }; return this.teleportToPlayer(t.player); },
  goto(t) { this.busy = { label: `going to ${t.text}` }; return this.gotoPlace(t.text, null); },
  // teleport straight to a place or area (only when a player said teleport)
  tpto(t) { return this.tpto(t); },
  lead(t) { this.busy = { label: `taking ${t.player} to ${t.text}` }; return this.gotoPlace(t.text, t.player); },
  follow(t) { this.busy = { label: `following ${t.text || t.player}` }; this.offPathSince = Date.now(); return this.follow(t); },
  emote(t) { return this.emote(t.text || t.arg, t.player); },
  look(t) { this.busy = { label: "looking around" }; return this.lookAround(t.player, t.text); },
  improve(t) { this.busy = { label: `improving the area for ${t.player}` }; return this.improve(t.player, t.text); },
  animals(t) { this.busy = { label: "caring for the farm animals" }; return this.animalCare(); },
  penpatrol(t) { this.busy = { label: "checking every pen in town for strays" }; return this.penPatrol(); },
  async tame() {
    this.busy = { label: "taming horses" };
    return await this.tameHorse()
      ?? refuse(this, "I couldn't find any wild horses nearby.");
  },
  garden(t) { this.busy = { label: "gardening" }; return this.gardenCare(); },
  kindness(t) { this.busy = { label: `doing something nice for ${t.friend}` }; return this.kindness(t.friend); },
  villagers(t) { this.busy = { label: "checking on the villagers" }; return this.villagerRounds(); },
  report(t) { this.busy = { label: "writing the mayor's report" }; return this.mayorReport(); },
  craft(t) { this.busy = { label: `crafting ${t.text}` }; return this.craft(t); },
  bake(t) { this.busy = { label: "baking bread" }; return this.bake(); },
  storehouse(t) { this.busy = { label: "sorting the storehouse" }; return this.gotoPlace("storehouse").then(() => D.inventory.refresh()).then((d) => `${Object.keys(d.items).length} kinds of items in stock`); },
  stock(t) { return D.inventory.refresh().then(() => this.say(D.inventory.summary(40))); },
  remap(t) { this.busy = { label: "surveying the roads" }; const back = this.bot.entity.position.clone(); return D.routes.remap(this).then(async (r) => { await rcon(`tp ${this.name} ${back.x} ${back.y} ${back.z}`); await this.settle(); return `mapped ${r.walk} walkable blocks`; }); },
  event(t) {
    const text = String(t.text || t.message || "").toLowerCase();
    this.busy = { label: "hosting a town celebration" };
    if (/titanic/.test(text)) return D.events.startTitanicGala(this);
    if (/firework/.test(text) && !/market|festival|mansion|aiden/.test(text)) return D.events.startStadiumFireworks(this);
    if (/aiden|mansion/.test(text)) return D.events.startAidenHouseGala(this);
    return D.events.startMarketDay(this);
  },
  play(t) {
    if (/\b(cart|minecart|wagon|train)\b/i.test(`${t.text} ${t.message}`)) {
      const npcsOnly = /\b(you guys|between (you|yourselves|them)|each other|without me|ai vs|vs ai|versus|against each other|yourselves|so i (can )?(see|watch)|watch you)\b/i.test(t.message ?? "");
      this.busy = { label: "playing minecart chase" };
      return D.carts.chase(this, npcsOnly ? null : t.player, npcsOnly);
    }
    const npcsOnly = /\b(you guys|between (you|yourselves|them)|each other|without me|ai vs|vs ai|versus|against each other|yourselves|so i (can )?(see|watch)|watch you)\b/i.test(t.message ?? "");
    const what = `${t.text || ""} ${t.message || ""}`;
    if (/\b(swim|pool|dip|splash)\b/i.test(what) && !/slide/i.test(what)) return D.games.swim(this, npcsOnly ? null : t.player);
    if (/slide|water/i.test(what)) return D.games.waterslide(this, npcsOnly ? null : t.player);
    const kind = /tag/i.test(t.text || t.message) ? "tag" : "soccer";
    this.busy = { label: `playing ${kind}` };
    return kind === "tag" ? D.games.tag(this, npcsOnly ? null : t.player) : D.games.soccer(this, npcsOnly ? null : t.player, npcsOnly);
  },
  agenda(t) {
    const slot = t.slot;
    this.busy = { label: slot.label };
    const act = slot.do;
    if (act === "bake") return this.bake();
    if (act === "smelt") return this.smeltIron();
    if (act === "garden") return D.team.due(`garden`, D.behaviors.schedules.gardenMinutes) ? (D.team.mark("garden"), this.gardenCare()) : this.wander();
    if (act === "animals") return D.team.due(`animals`, D.behaviors.schedules.animalCareMinutes) ? (D.team.mark("animals"), this.penCare()) : this.wander();
    if (act === "farm") return this.farmCare();
    if (act === "kitchen" || act === "restaurant") return this.kitchenDuty();
    if (act === "storehouse") return EXTRA.storehouse.call(this, t);
    if (act === "rounds") {
      if (this.name === D.behaviors.roles?.mayor) return this.maintenance();
      return this.wander();
    }
    if (act === "craft") return this.craftChore();
    if (act === "home") return this.goHome();
    if (act === "visit") { const f = D.friendOf(this.name); return f ? this.kindness(f) : this.wander(); }
    if (act === "relax" || act === "leisure") return this.leisure({});
    return Math.random() < (D.behaviors.leisure?.chance ?? 0.35) ? this.leisure({}) : this.wander();
  },
};

// Small useful crafting for the storehouse during the day (only from real materials).

const actionMethods = {
  async runTask(t) {
    this.current = t;
    const last = t.todo && D.team.work.entries.at(-1);
    let id = null;
    if (LEDGER.has(t.type)) {
      const pos = D.team.snapshot.players[t.player] ?? this.bot.entity?.position;
      id = D.team.addWork({ by: this.name, type: t.type, label: labelOf(t),
        player: t.player, agenda: !!t.agenda, todo: t.todo,
        ...(pos ? { x: Math.floor(pos.x), z: Math.floor(pos.z) } : {}) });
    }
    try {
      const handler = EXTRA[t.type];
      const res = handler ? await handler.call(this, t) : await D.baseRunTask.call(this, t);
      const status = this.cancel ? "stopped"
        : res === WAITING || res?.refused ? "nothing" : "done";
      const said = res?.refused ?? res;
      const result = typeof said === "string" ? said.slice(0, 120) : null;
      if (id) {
        D.team.updateWork(id, { status, ...(result !== null && { result }) });
      } else if (t.todo && !claimWork(this.name, t.todo, last)
        && OWN_LOG.has(t.type)) {
        D.team.addWork({ by: this.name, type: t.type, todo: t.todo,
          label: `${t.type} ${t.text ?? ""}`.trim(),
          // not "failed", which asks the paid mayor for help (onFailure)
          status: this.cancel ? "stopped" : "nothing",
          result: res || "there was nothing to do" });
      }
      // a duty that found nothing to do ("planted 0 flowers", every count 0) rests an extra hour, so the NPC spends
      // that time on something else instead of repeating the empty round every few minutes
      if (t.dutyKey && typeof res === "string" && !this.cancel) {
        const counts = res.match(/\d+/g) ?? [];
        if (counts.length && counts.every((n) => Number(n) === 0)) {
          D.team.schedule[t.dutyKey] = Date.now() + 60 * 60000;
          D.team.persist();
          log(this.name, `${t.dutyKey}: nothing to do, resting it for an hour`);
        }
      }
      return res;
    } catch (e) {
      if (id) D.team.updateWork(id, { status: "failed", result: e.message });
      throw e;
    } finally {
      this.current = null;
      if (this.scaffold) await this.dropScaffold().catch(() => {});
    }
  },
};

module.exports = {
  LEDGER,
  OWN_LOG,
  OWN_LOG_COMMAND,
  EXTRA,
  actionMethods,
};
