// Town registry: every villager gets a name, a job and a house. An NPC checks the table every hour, brings
// wandering workers back to their workstation, restores lost jobs and registers newcomers.
const path = require("path");
const { log, rcon, readJSON, writeJSON } = require("./core");
const { isNpcName } = require("./npcs");
const stations = require("./stations");
const libraryFloors = require("./libraryfloors");
// "is the block at x y z <what>" (a block id or a #tag), asked of the server
const rconIs = async (what, x, y, z) => /passed/i.test((await rcon(`execute if block ${x} ${y} ${z} ${what}`)) ?? "");

const REG_PATH = path.join(__dirname, "..", "villagers.json");
const NAMES = ["Aldric", "Bertha", "Cedric", "Dora", "Edmund", "Freya", "Godfrey", "Hilda", "Ivo", "Juliana", "Kendrick", "Lettice",
  "Merek", "Nell", "Osric", "Petra", "Quentin", "Rowena", "Sewell", "Tilda", "Ulric", "Vera", "Wystan", "Yvaine", "Alaric", "Brigid",
  "Conrad", "Elsbeth", "Fulk", "Gisela", "Hamond", "Isolde", "Jocelyn", "Leofric", "Matilda", "Norbert", "Odette", "Percival", "Rosamund",
  "Swithin", "Theda", "Uther", "Wilhelmina", "Anselm", "Beatrix", "Crispin", "Emmeline", "Florian", "Guinevere", "Hubert", "Imogen"];

// villagers read per census command: their UUIDs fit in one RCON packet
const CENSUS_BATCH = 30;
const UUID_INTS = /\[I; (-?\d+), (-?\d+), (-?\d+), (-?\d+)\]/g;
// the census running now (Villagers.allUuids), or null
let running = null;

// Returns how many entities a "tag ... add" reply says it tagged: N for
// "Added tag 'x' to N entities", 1 for "Added tag 'x' to <name>", and 0
// for any other reply.
function taggedCount(reply) {
  const many = String(reply ?? "").match(/^Added tag '\w+' to (\d+) entities$/);
  if (many) return Number(many[1]);
  return Number(/^Added tag '\w+' to /.test(String(reply ?? "")));
}

// Returns whether a "tag ... remove" reply is one the game gives: tags
// removed from some entities, or none carrying the tag.
const removed = (reply) => reply === "No entity was found"
  || /^Removed tag '\w+' from /.test(String(reply ?? ""));

// Reads every loaded villager's UUID in batches, or returns null when a
// command fails or answers otherwise than expected (Villagers.allUuids).
// The cleanup at the end is best effort: the next census clears what it
// leaves.
async function census() {
  const uuids = [];
  try {
    // the tags a census that was cut short left behind
    for (const tag of ["vc_counted", "vc_batch"]) {
      if (!removed(await rcon(`tag @e[tag=${tag}] remove ${tag}`))) {
        return null;
      }
    }
    for (;;) {
      const tagged = await rcon("tag @e[type=minecraft:villager,"
        + `tag=!vc_counted,limit=${CENSUS_BATCH}] add vc_batch`);
      if (tagged === "No entity was found") return uuids;
      const count = taggedCount(tagged);
      if (!count) return null;
      const reply = await rcon("execute as @e[type=minecraft:villager,"
        + "tag=vc_batch] run data get entity @s UUID");
      const batch = [...String(reply ?? "").matchAll(UUID_INTS)]
        .map((match) => uuidFromInts(match.slice(1, 5).map(Number)));
      if (batch.length !== count) return null;
      const counted = await rcon("tag @e[tag=vc_batch] add vc_counted");
      if (taggedCount(counted) !== count) return null;
      // an untag that fails leaves this batch tagged, so the next batch
      // reads more UUIDs than it tagged and fails the census; after the
      // last batch nothing is read again
      await rcon("tag @e[tag=vc_batch] remove vc_batch");
      uuids.push(...batch);
      if (count < CENSUS_BATCH) return uuids;
    }
  } finally {
    await rcon("tag @e[tag=vc_counted] remove vc_counted");
    await rcon("tag @e[tag=vc_batch] remove vc_batch");
  }
}

const uuidFromInts = (ints) => ints.map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("")
  .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
const posFrom = (s) => { const m = s?.match(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/); return m ? { x: Math.floor(+m[1]), y: Math.floor(+m[2]), z: Math.floor(+m[3]) } : null; };
const memPos = (s, key) => { const m = s?.match(new RegExp(`"minecraft:${key}": \\{value: \\{pos: \\[I; (-?\\d+), (-?\\d+), (-?\\d+)\\]`)); return m ? { x: +m[1], y: +m[2], z: +m[3] } : null; };
const dist = (a, b) => (a && b ? Math.abs(a.x - b.x) + Math.abs(a.z - b.z) : Infinity);
// Makes the block at spot, with x, y and z, the villager's workstation. Left
// to itself a librarian takes any free lectern in the tower, on any floor.
const claim = (uuid, spot) => rcon(`data modify entity ${uuid} `
  + "Brain.memories.\"minecraft:job_site\" set value "
  + `{value:{pos:[I;${spot.x},${spot.y},${spot.z}],`
  + "dimension:\"minecraft:overworld\"}}");
const WORKSTATIONS = {
  armorer: "minecraft:blast_furnace",
  butcher: "minecraft:smoker",
  cartographer: "minecraft:cartography_table",
  cleric: "minecraft:brewing_stand",
  farmer: "minecraft:composter",
  fisherman: "minecraft:barrel",
  fletcher: "minecraft:fletching_table",
  leatherworker: "minecraft:cauldron",
  librarian: "minecraft:lectern",
  mason: "minecraft:stonecutter",
  shepherd: "minecraft:loom",
  toolsmith: "minecraft:smithing_table",
  weaponsmith: "minecraft:grindstone",
};

// a worker farther than this (blocks, along x and z) has strayed
const STRAY = 24;

// Returns the bed a villager sleeps in: the one the town assigned, else
// the one it claimed; null when it has none.
const bedOf = (villager) => villager.assignedBed ?? villager.home ?? null;

// Returns "day" for the working day (1000 < ticks < 11000), "night" for
// the night villagers sleep in (12500 <= ticks < 23000), and null for
// any other time: dawn, dusk, out of range or unknown (null, NaN).
function dayPhase(ticks) {
  if (ticks > 1000 && ticks < 11000) return "day";
  if (ticks >= 12500 && ticks < 23000) return "night";
  return null;
}

// Returns "work" when a worker strayed from its workstation in the
// "day" phase, "home" when it strayed from its bed (bedOf) at "night",
// and null when it is close enough, has no bed at night, or the phase
// is null. check() passes only workers with a workstation (jobSite).
function belongs(villager, position, phase) {
  const bed = bedOf(villager);
  const far = (target) => dist(position, target) > STRAY;
  if (phase === "day" && far(villager.jobSite)) return "work";
  if (phase === "night" && bed && far(bed)) return "home";
  return null;
}

// counts summon() calls, so two in the same millisecond get distinct tags
let summonCount = 0;

const PROTECTED_HOUSES = new Set(["mistral house", "qwen house",
  "gemini house", "glimmer house", "abe house", "player house",
  "aiden house"]);

class Villagers {
  // inventory: the storehouse's Inventory, which workstations come from;
  // libraryFn() -> the library tower's floors (libraryfloors.floorsOf),
  // or null to staff no floors
  constructor(placesFn, inventory, libraryFn = () => null) {
    this.placesFn = placesFn;
    this.inventory = inventory;
    this.libraryFn = libraryFn;
    this.reg = readJSON(REG_PATH, { villagers: {}, checks: [] });
  }
  save() { writeJSON(REG_PATH, this.reg); }
  list() { return Object.values(this.reg.villagers).filter((v) => v.status !== "gone"); }
  // Returns a Set of the "x,y,z" of every workstation the register knows a
  // villager for. A villager the last check did not see ("gone") counts,
  // since it may only be unloaded; one that was replaced does not.
  knownSites() {
    return new Set(Object.values(this.reg.villagers)
      .filter(({ jobSite, replacedBy }) => jobSite && !replacedBy)
      .map(({ jobSite: { x, y, z } }) => `${x},${y},${z}`));
  }

  nearestPlace(p) {
    let best = null, bd = 60;
    for (const [k, v] of Object.entries(this.placesFn())) {
      if (v.source === "sign") continue;
      const d = dist(p, v);
      if (d < bd) { bd = d; best = k; }
    }
    return best ?? (p ? `${p.x} ${p.z}` : "unknown");
  }

  async readOne(uuid) {
    const [pos, data, name, brain, ageRaw] = await Promise.all([
      rcon(`data get entity ${uuid} Pos`), rcon(`data get entity ${uuid} VillagerData`),
      rcon(`data get entity ${uuid} CustomName`), rcon(`data get entity ${uuid} Brain.memories`),
      rcon(`data get entity ${uuid} Age`),
    ]);
    if (!pos || /No entity|not found/i.test(pos)) return null;
    const age = Number(ageRaw?.match(/entity data: (-?\d+)/)?.[1] ?? 0);
    return {
      pos: posFrom(pos),
      profession: data?.match(/profession: "minecraft:([a-z_]+)"/)?.[1] ?? "none",
      level: Number(data?.match(/level: (\d+)/)?.[1] ?? 1),
      type: data?.match(/type: "minecraft:([a-z_]+)"/)?.[1] ?? "plains",
      customName: name?.match(/entity data: "([^"]*)"/)?.[1] ?? null,
      jobSite: memPos(brain, "job_site"),
      home: memPos(brain, "home"),
      age,
      isBaby: age < 0,
    };
  }

  // --- villagers struck by lightning ---------------------------------------------------------------------------
  // A villager hit by lightning becomes a witch that keeps its name. Find named witches that were ours, remove them and
  // bring the villager back: same name and profession, same house and bed, standing at its workplace.
  byName(name) {
    return Object.values(this.reg.villagers).filter((v) => v.name === name)
      .sort((a, b) => Date.parse(b.checkedAt ?? b.joined ?? 0) - Date.parse(a.checkedAt ?? a.joined ?? 0))[0] ?? null;
  }
  async scanWitches() {
    const r = await rcon("execute as @e[type=minecraft:witch,name=!Witch] run data get entity @s CustomName");
    const names = new Set([...String(r ?? "").matchAll(/entity data: "([^"]+)"/g)].map((m) => m[1]));
    const back = [];
    for (const n of names) {
      if (!this.byName(n)) continue;
      await rcon(`kill @e[type=minecraft:witch,name="${n}"]`);
      log("villagers", `${n} had been turned into a witch - removed the witch`);
      const r2 = await this.respawn(n, "turned into a witch by lightning");
      if (r2) back.push(r2);
    }
    return back;
  }
  // a free spot next to (x,y,z): air at feet and head, something solid below
  async standSpot(p) {
    const air = async (x, y, z) => /passed/i.test((await rcon(`execute if block ${x} ${y} ${z} #minecraft:air`)) ?? "");
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
      for (const dy of [0, 1, -1]) {
        const x = p.x + dx, y = p.y + dy, z = p.z + dz;
        if ((await air(x, y, z)) && (await air(x, y + 1, z)) && !(await air(x, y - 1, z))) return { x, y, z };
      }
    }
    return null;
  }
  // Takes a villager to its workstation, which it remembers again, or to
  // its bed without one. Returns where it is now, or null when it has
  // neither or no free spot is beside it.
  async takeBack(uuid) {
    const { jobSite, profession, ...villager } = this.reg.villagers[uuid] ?? {};
    const goal = jobSite ?? bedOf(villager);
    const spot = goal && await this.standSpot(goal);
    if (!spot) return null;
    await rcon(`tp ${uuid} ${spot.x + 0.5} ${spot.y} ${spot.z + 0.5}`);
    if (!jobSite) return "back at its bed";
    await claim(uuid, jobSite);
    return `back at its work as ${profession}`;
  }

  // Summons a villager that stays (PersistenceRequired) at spot; returns
  // its uuid, or null (logged) when the server did not report one.
  async summon(spot, name, profession, type) {
    const worker = profession !== "none" && profession !== "nitwit";
    const tag = `respawn_${Date.now()}_${++summonCount}`;
    // level 1 with 1 XP: keeps the profession locked and gives fresh
    // level-1 trades that grow normally
    const data = `{profession:"minecraft:${profession}",level:1,`
      + `type:"minecraft:${type}"}`;
    const result = await rcon(`summon minecraft:villager ${spot.x + 0.5} `
      + `${spot.y} ${spot.z + 0.5} {CustomName:"${name}",`
      + `PersistenceRequired:1b,Tags:["${tag}"],VillagerData:${data}`
      + `${worker ? ",Xp:1" : ""}}`);
    const reply = await rcon(`data get entity @e[tag=${tag},limit=1] UUID`);
    const match = String(reply ?? "")
      .match(/\[I; (-?\d+), (-?\d+), (-?\d+), (-?\d+)\]/);
    if (!match) {
      log("villagers",
        `couldn't summon ${name}: ${result ?? ""} ${reply ?? ""}`);
      return null;
    }
    await rcon(`tag @e[tag=${tag}] remove ${tag}`);
    return uuidFromInts(match.slice(1, 5).map(Number));
  }
  async respawn(name, why = "lost") {
    const old = this.byName(name);
    if (!old) return null;
    if (/passed/i.test((await rcon(`execute if entity @e[type=minecraft:villager,name="${name}"]`)) ?? "")) return null;   // already alive
    const site = old.jobSite ?? old.home ?? old.last;
    if (!site) return null;
    const spot = (await this.standSpot(site)) ?? (old.last ? { x: Math.floor(old.last.x), y: Math.floor(old.last.y), z: Math.floor(old.last.z) } : { x: site.x, y: site.y + 1, z: site.z });
    const prof = old.profession && old.profession !== "none" ? old.profession : "none";
    const uuid = await this.summon(spot, name, prof, old.type ?? "plains");
    if (!uuid) return null;
    const bed = old.assignedBed ?? old.home;
    if (bed) await rcon(`data merge entity ${uuid} {Brain:{memories:{"minecraft:home":{value:{pos:[I;${bed.x},${bed.y},${bed.z}],dimension:"minecraft:overworld"}}}}}`);
    const now = new Date().toISOString();
    old.status = "gone"; old.goneReason = why; old.replacedBy = uuid;
    const keep = ["profession", "jobSite", "home", "house", "workplace",
      "assignedHouse", "assignedBed", "type", "floor"];
    this.reg.villagers[uuid] = { uuid, name, ...Object.fromEntries(keep.filter((k) => old[k] !== undefined).map((k) => [k, old[k]])),
      joined: now, level: 1, last: spot, checkedAt: now, checkedBy: "respawn", isBaby: false, respawnOf: old.uuid };
    this.save();
    log("villagers", `${name} the ${prof} is back at ${spot.x} ${spot.y} ${spot.z} (${why})`);
    return { name, profession: prof, at: spot };
  }

  // Returns the UUIDs of every loaded villager, or null when the census
  // failed. An RCON reply is one packet of about 4 KB, which holds some
  // 45 villagers' UUIDs, so the villagers are read CENSUS_BATCH at a time:
  // each batch is tagged, read and marked as counted. A tag, read or
  // count command that fails or answers otherwise than the game does, or a
  // batch read short or long, makes the whole census fail; a failed untag
  // shows as the next batch reading long, and the cleanup at the end is a
  // best effort the next census's clearing backs up. The tags are shared
  // by every census, so a call made while one runs gets that census's
  // answer.
  allUuids() {
    running ??= census().finally(() => { running = null; });
    return running;
  }

  // Full check of the town. Returns a report; `mover` is the NPC doing the rounds (for chat + walking).
  // phase: "day", "night" or null (dayPhase)
  async check(by, phase) {
    const uuids = await this.allUuids();
    const library = this.libraryFn();
    const used = new Set(this.list().map((v) => v.name));
    const report = {
      total: uuids?.length ?? 0, working: 0, newcomers: 0, jobsRestored: 0,
      broughtBack: 0, sentHome: 0, gone: 0, idle: 0, librariansPlaced: 0,
      problems: [],
      wanted: [],  // workstations the storehouse has none of, to be made
    };
    // without a full census a villager not seen is not gone: check nothing
    if (!uuids) {
      report.problems.push("the villager census failed, so nobody was "
        + "checked");
      log("villagers", `${by}: the villager census failed`);
      return report;
    }
    const seen = new Set();
    for (const uuid of uuids) {
      seen.add(uuid);
      const cur = await this.readOne(uuid);
      if (!cur) continue;
      let v = this.reg.villagers[uuid];
      if (v && Object.values(this.reg.villagers).some((o) => o.uuid !== uuid && o.name === v.name && o.status !== "gone")) {
        v.name = NAMES.find((n) => !used.has(n)) ?? `${v.name} II`;
        used.add(v.name);
      }
      if (!v) {
        const name = cur.customName && !used.has(cur.customName) && !isNpcName(cur.customName) ? cur.customName
          : NAMES.find((n) => !used.has(n)) ?? `Villager ${Object.keys(this.reg.villagers).length + 1}`;
        used.add(name);
        v = this.reg.villagers[uuid] = { uuid, name, profession: cur.profession, joined: new Date().toISOString() };
        report.newcomers++;
      }
      if (cur.customName !== v.name && !isNpcName(cur.customName)) {
        await rcon(`data merge entity ${uuid} {CustomName:"${v.name}"}`);
      }
      // a registered worker who lost their profession gets it back (level 2 keeps it locked)
      if (cur.profession === "none" && v.profession && v.profession !== "none" && v.profession !== "nitwit") {
        await rcon(`data merge entity ${uuid} {VillagerData:{profession:"minecraft:${v.profession}",level:2,type:"minecraft:${cur.type}"}}`);
        report.jobsRestored++;
        cur.profession = v.profession;
      } else if (cur.profession !== "none") {
        v.profession = cur.profession;
      }
      // a library floor's keeper works on its floor: it forgets a
      // workstation anywhere else and gets its floor's lectern below
      if (library && cur.jobSite
        && libraryFloors.offFloor(library, v, cur.jobSite)) {
        await rcon(`data remove entity ${uuid} `
          + `Brain.memories."minecraft:job_site"`);
        cur.jobSite = null;
        v.jobSite = null;
      }
      // AUTO-REPAIR: an employed villager without a workstation gets one
      // AT ITS HOME (lib/stations.js), out of the storehouse and never
      // from nothing, and is taken
      // there to claim it. Placing it beside wherever the villager stood filled the plaza fountains with ~40 stations.
      if (!cur.jobSite && v.profession !== "none" && v.profession !== "nitwit" && cur.pos) {
        const wsBlock = WORKSTATIONS[v.profession];
        // a library floor's keeper gets its lectern on its floor
        const floor = library?.floors.find((each) => each.key === v.floor);
        const bed = floor ?? v.assignedBed ?? v.home ?? cur.home;
        if (wsBlock && !bed) report.problems.push(`${v.name} (${v.profession}) has no workstation and no home to put one in`);
        if (wsBlock && bed) {
          const { how, spot } = await this.supply(bed, wsBlock);
          if (how === "none stored") {
            report.wanted.push(wsBlock.replace("minecraft:", ""));
          }
          if (how === "not placed") {
            report.problems.push(`${v.name} (${v.profession}): a workstation `
              + `could not be set down near ${bed.x} ${bed.y} ${bed.z}`);
          }
          if (how === "no spot") {
            report.problems.push(`${v.name} (${v.profession}): no dry spot `
              + "for a workstation near its bed at "
              + `${bed.x} ${bed.y} ${bed.z}`);
          }
          if (spot) {
            await rcon(`tp ${uuid} ${spot.stand.x + 0.5} ${spot.stand.y} ${spot.stand.z + 0.5}`);
            log("villagers", `${how} ${wsBlock} for ${v.name} at home, `
              + `${spot.x} ${spot.y} ${spot.z}`);
            if (floor) await claim(uuid, spot);
            await new Promise((r) => setTimeout(r, 1200));
            const recheck = await this.readOne(uuid);
            if (recheck?.jobSite) {
              cur.jobSite = recheck.jobSite;
              v.jobSite = recheck.jobSite;
              report.jobsRestored++;
            }
          }
        }
      }

      if (cur.jobSite) v.jobSite = cur.jobSite;
      
      // Auto-assign to dedicated named house if available
      const ownHouseKey = `${v.name.toLowerCase()} house`;
      const places = this.placesFn();
      if (!v.assignedHouse && places[ownHouseKey]) {
        v.assignedHouse = ownHouseKey;
      }

      // Check if villager is located in/around Aiden's woodland mansion
      const isMansion = cur.pos && dist(cur.pos, { x: -113, z: 143 }) < 65;

      // If villager has an assigned bed, enforce it and protect NPC houses
      if (v.assignedBed) {
        if (!cur.home || dist(cur.home, v.assignedBed) > 2 || (cur.home && !isMansion && PROTECTED_HOUSES.has(this.nearestPlace(cur.home)))) {
          await rcon(`data merge entity ${uuid} {Brain:{memories:{"minecraft:home":{value:{pos:[I;${v.assignedBed.x},${v.assignedBed.y},${v.assignedBed.z}],dimension:"minecraft:overworld"}}}}}`);
          cur.home = v.assignedBed;
        }
        v.home = v.assignedBed;
        v.house = v.assignedHouse || this.nearestPlace(v.assignedBed);
      } else {
        // Prevent assigning villager to NPC or player houses, but allow mansion resident quarters
        const candidateHouse = this.nearestPlace(cur.home ?? v.jobSite ?? cur.pos);
        if (isMansion) {
          if (cur.home) v.home = cur.home;
          v.house = v.assignedHouse || (cur.pos.y >= 85 ? "woodland mansion floor 3" : cur.pos.y >= 75 ? "woodland mansion floor 2" : "woodland mansion floor 1");
          if (v.home && !v.assignedBed) v.assignedBed = v.home;
        } else if (PROTECTED_HOUSES.has(candidateHouse)) {
          // Clear stolen home memory
          if (cur.home) {
            await rcon(`data remove entity ${uuid} Brain.memories."minecraft:home"`);
            cur.home = null;
          }
          v.house = v.assignedHouse || "villager quarter";
        } else {
          if (cur.home) v.home = cur.home;
          // a library floor's keeper lives on its floor (staffLibrary)
          v.house = v.floor ? v.assignedHouse : candidateHouse;
          if (v.home && !v.assignedBed) v.assignedBed = v.home;
        }
      }
      v.workplace = v.jobSite ? `${this.nearestPlace(v.jobSite)} (${v.jobSite.x} ${v.jobSite.y} ${v.jobSite.z})` : null;
      v.last = cur.pos;
      v.level = cur.level;
      v.isBaby = cur.isBaby;
      v.status = "ok";
      if (cur.isBaby) {
        v.status = "child";
        if (!v.name.startsWith("Little ")) {
          v.name = `Little ${v.name}`;
          await rcon(`data merge entity ${uuid} {CustomName:"${v.name}"}`);
        }
      } else if (v.profession === "none" || v.profession === "nitwit") { v.status = "no job"; report.idle++; }
      else if (!v.jobSite) { v.status = "no workstation"; report.problems.push(`${v.name} the ${v.profession} has no workstation`); }
      else {
        const where = belongs(v, cur.pos, phase);
        if (where === "work") {
          const job = v.jobSite;
          await rcon(`tp ${uuid} ${job.x + 0.5} ${job.y} ${job.z + 1.5}`);
          v.status = "brought back to work";
          report.broughtBack++;
        } else if (where === "home") {
          const bed = bedOf(v);
          await rcon(`tp ${uuid} ${bed.x + 0.5} ${bed.y} ${bed.z + 0.5}`);
          v.status = "sent home for the night";
          report.sentHome++;
        } else if (phase === "day" && library
          && libraryFloors.offFloor(library, v, cur.pos)) {
          // beside its lectern, on a free spot (respawn() does the same)
          const job = v.jobSite;
          const stand = (await this.standSpot(job))
            ?? { x: job.x, y: job.y + 1, z: job.z };
          await rcon(`tp ${uuid} ${stand.x + 0.5} ${stand.y} ${stand.z + 0.5}`);
          v.status = "brought back to its floor";
          report.broughtBack++;
        } else report.working++;
      }
      v.checkedAt = new Date().toISOString();
      v.checkedBy = by;
    }
    for (const v of Object.values(this.reg.villagers)) {
      if (!seen.has(v.uuid) && v.status !== "gone") { v.status = "gone"; report.gone++; }
    }
    if (library) await this.staffLibrary(library, report);
    this.reg.checks = [...(this.reg.checks ?? []), { at: new Date().toISOString(), by, ...report }].slice(-48);
    this.save();
    log("villagers", `${by} checked the town:`, JSON.stringify(report));
    return report;
  }

  // Finds block near bed, or sets down one out of the storehouse:
  // stations.supplyStation()'s { how, spot }.
  supply(bed, block) {
    return stations.supplyStation(bed, block, {
      is: rconIs,
      withdraw: async (id) => (await this.inventory.withdraw(id, 1)).taken,
      place: async ({ x, y, z }) => /^Changed/.test(
        await rcon(`setblock ${x} ${y} ${z} ${block} keep`)),
      putBack: (id) => this.inventory.deposit(id, 1),
    });
  }
  // Returns a lectern on a library floor (one already there, else one out
  // of the storehouse): {x, y, z, stand}. Null, with what is missing in
  // the report, when there is none.
  async lecternOn(floor, report) {
    const block = WORKSTATIONS.librarian;
    const { how, spot } = await this.supply(floor, block);
    if (spot) return spot;
    if (how === "none stored") {
      report.wanted.push(block.replace("minecraft:", ""));
    } else {
      report.problems.push(
        `no lectern on the library's ${floor.key}: ${how}`);
    }
    return null;
  }

  // Keeps one librarian on each library floor (libraryfloors.staffPlan):
  // a spare in the tower takes an empty floor, and a floor no spare can
  // fill gets a new librarian. The floor's lectern becomes its
  // workstation; the next check records it.
  async staffLibrary(library, report) {
    const plan = libraryFloors.staffPlan(library, this.list());
    const keep = (villager, floor, stand) => {
      Object.assign(villager, { floor: floor.key, profession: "librarian",
        assignedHouse: libraryFloors.houseOf(floor.key), jobSite: null,
        last: stand });
      villager.house = villager.assignedHouse;
      report.librariansPlaced++;
      log("villagers",
        `${villager.name} keeps the library's ${floor.key} (${floor.name})`);
    };
    // stops keeping its floor
    const release = (villager) => {
      const house = libraryFloors.houseOf(villager.floor);
      if (villager.assignedHouse === house) delete villager.assignedHouse;
      delete villager.floor;
    };
    plan.release.forEach(release);
    // the spares take the first floors that get a lectern
    const spares = plan.assign.map((each) => each.villager);
    const used = new Set(this.list().map((villager) => villager.name));
    for (const floor of [...plan.assign.map((each) => each.floor),
      ...plan.summon]) {
      // past the name list (a big town uses it up), the floor's librarian
      const name = spares.length ? null
        : NAMES.find((each) => !used.has(each)) ?? `${floor.name} Librarian`;
      if (used.has(name)) {
        report.problems.push(`no name left for the ${floor.name} librarian`);
        continue;
      }
      const spot = await this.lecternOn(floor, report);
      if (!spot) continue;
      const spare = spares.shift();
      if (spare) {
        const { uuid } = spare;
        if (spare.profession !== "librarian") {
          await rcon(`data merge entity ${uuid} {VillagerData:`
            + `{profession:"minecraft:librarian",level:1},Xp:1}`);
        }
        await claim(uuid, spot);
        const { x, y, z } = spot.stand;
        await rcon(`tp ${uuid} ${x + 0.5} ${y} ${z + 0.5}`);
        keep(spare, floor, spot.stand);
        continue;
      }
      const uuid = await this.summon(spot.stand, name, "librarian", "plains");
      if (!uuid) continue;
      await claim(uuid, spot);
      used.add(name);
      const now = new Date().toISOString();
      const villager = this.reg.villagers[uuid] = { uuid, name, joined: now,
        level: 1, status: "ok", checkedAt: now, checkedBy: "library" };
      keep(villager, floor, spot.stand);
    }
    // a second keeper of a floor that cannot move lets it go
    spares.filter((spare) => spare.floor).forEach(release);
  }

  summary(limit = 60) {
    return this.list().slice(0, limit).map((v) => `${v.name} the ${v.profession} (${v.house}${v.status && v.status !== "ok" ? `, ${v.status}` : ""})`).join("; ");
  }
  lastCheck() { return this.reg.checks?.at(-1) ?? null; }
}

module.exports = { Villagers, belongs, dayPhase };
