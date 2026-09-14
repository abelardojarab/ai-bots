// Town registry: every villager gets a name, a job and a house. An NPC checks the table every hour, brings
// wandering workers back to their workstation, restores lost jobs and registers newcomers.
const path = require("path");
const { log, rcon, readJSON, writeJSON } = require("./core");

const REG_PATH = path.join(__dirname, "..", "villagers.json");
const NAMES = ["Aldric", "Bertha", "Cedric", "Dora", "Edmund", "Freya", "Godfrey", "Hilda", "Ivo", "Juliana", "Kendrick", "Lettice",
  "Merek", "Nell", "Osric", "Petra", "Quentin", "Rowena", "Sewell", "Tilda", "Ulric", "Vera", "Wystan", "Yvaine", "Alaric", "Brigid",
  "Conrad", "Elsbeth", "Fulk", "Gisela", "Hamond", "Isolde", "Jocelyn", "Leofric", "Matilda", "Norbert", "Odette", "Percival", "Rosamund",
  "Swithin", "Theda", "Uther", "Wilhelmina", "Anselm", "Beatrix", "Crispin", "Emmeline", "Florian", "Guinevere", "Hubert", "Imogen"];

const uuidFromInts = (ints) => ints.map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("")
  .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
const posFrom = (s) => { const m = s?.match(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/); return m ? { x: Math.floor(+m[1]), y: Math.floor(+m[2]), z: Math.floor(+m[3]) } : null; };
const memPos = (s, key) => { const m = s?.match(new RegExp(`"minecraft:${key}": \\{value: \\{pos: \\[I; (-?\\d+), (-?\\d+), (-?\\d+)\\]`)); return m ? { x: +m[1], y: +m[2], z: +m[3] } : null; };
const dist = (a, b) => (a && b ? Math.abs(a.x - b.x) + Math.abs(a.z - b.z) : Infinity);
const PROTECTED_HOUSES = new Set(["laguna house", "qwen house", "gemini house", "abe house", "player house", "aiden house"]);

class Villagers {
  constructor(placesFn) {
    this.placesFn = placesFn;
    this.reg = readJSON(REG_PATH, { villagers: {}, checks: [] });
  }
  save() { writeJSON(REG_PATH, this.reg); }
  list() { return Object.values(this.reg.villagers).filter((v) => v.status !== "gone"); }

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
    const [pos, data, name, brain] = await Promise.all([
      rcon(`data get entity ${uuid} Pos`), rcon(`data get entity ${uuid} VillagerData`),
      rcon(`data get entity ${uuid} CustomName`), rcon(`data get entity ${uuid} Brain.memories`),
    ]);
    if (!pos || /No entity|not found/i.test(pos)) return null;
    return {
      pos: posFrom(pos),
      profession: data?.match(/profession: "minecraft:([a-z_]+)"/)?.[1] ?? "none",
      level: Number(data?.match(/level: (\d+)/)?.[1] ?? 1),
      type: data?.match(/type: "minecraft:([a-z_]+)"/)?.[1] ?? "plains",
      customName: name?.match(/entity data: "([^"]*)"/)?.[1] ?? null,
      jobSite: memPos(brain, "job_site"),
      home: memPos(brain, "home"),
    };
  }

  async allUuids() {
    const r = await rcon("execute as @e[type=minecraft:villager] run data get entity @s UUID");
    return [...String(r ?? "").matchAll(/\[I; (-?\d+), (-?\d+), (-?\d+), (-?\d+)\]/g)].map((m) => uuidFromInts(m.slice(1, 5).map(Number)));
  }

  // Full check of the town. Returns a report; `mover` is the NPC doing the rounds (for chat + walking).
  async check(by, isDay) {
    const uuids = await this.allUuids();
    const used = new Set(this.list().map((v) => v.name));
    const report = { total: uuids.length, working: 0, newcomers: 0, jobsRestored: 0, broughtBack: 0, gone: 0, idle: 0, problems: [] };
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
        const name = cur.customName && !used.has(cur.customName) && !/^(Qwen|Laguna|Gemini)$/.test(cur.customName) ? cur.customName
          : NAMES.find((n) => !used.has(n)) ?? `Villager ${Object.keys(this.reg.villagers).length + 1}`;
        used.add(name);
        v = this.reg.villagers[uuid] = { uuid, name, profession: cur.profession, joined: new Date().toISOString() };
        report.newcomers++;
      }
      if (cur.customName !== v.name && !/^(Qwen|Laguna|Gemini)$/.test(cur.customName ?? "")) {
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
      if (cur.jobSite) v.jobSite = cur.jobSite;
      
      // Auto-assign to dedicated named house if available
      const ownHouseKey = `${v.name.toLowerCase()} house`;
      const places = this.placesFn();
      if (!v.assignedHouse && places[ownHouseKey]) {
        v.assignedHouse = ownHouseKey;
      }

      // If villager has an assigned bed, enforce it and protect NPC houses
      if (v.assignedBed) {
        if (!cur.home || dist(cur.home, v.assignedBed) > 2 || (cur.home && PROTECTED_HOUSES.has(this.nearestPlace(cur.home)))) {
          await rcon(`data merge entity ${uuid} {Brain:{memories:{"minecraft:home":{value:{pos:[I;${v.assignedBed.x},${v.assignedBed.y},${v.assignedBed.z}],dimension:"minecraft:overworld"}}}}}`);
          cur.home = v.assignedBed;
        }
        v.home = v.assignedBed;
        v.house = v.assignedHouse || this.nearestPlace(v.assignedBed);
      } else {
        // Prevent assigning villager to NPC or player houses
        const candidateHouse = this.nearestPlace(cur.home ?? v.jobSite ?? cur.pos);
        if (PROTECTED_HOUSES.has(candidateHouse)) {
          // Clear stolen home memory
          if (cur.home) {
            await rcon(`data remove entity ${uuid} Brain.memories."minecraft:home"`);
            cur.home = null;
          }
          v.house = v.assignedHouse || "villager quarter";
        } else {
          if (cur.home) v.home = cur.home;
          v.house = candidateHouse;
          if (v.home && !v.assignedBed) v.assignedBed = v.home;
        }
      }
      v.workplace = v.jobSite ? `${this.nearestPlace(v.jobSite)} (${v.jobSite.x} ${v.jobSite.y} ${v.jobSite.z})` : null;
      v.last = cur.pos;
      v.level = cur.level;
      v.status = "ok";
      if (v.profession === "none" || v.profession === "nitwit") { v.status = "no job"; report.idle++; }
      else if (!v.jobSite) { v.status = "no workstation"; report.problems.push(`${v.name} the ${v.profession} has no workstation`); }
      else if (isDay && dist(cur.pos, v.jobSite) > 24) {
        await rcon(`tp ${uuid} ${v.jobSite.x + 0.5} ${v.jobSite.y} ${v.jobSite.z + 1.5}`);
        v.status = "brought back to work";
        report.broughtBack++;
      } else report.working++;
      v.checkedAt = new Date().toISOString();
      v.checkedBy = by;
    }
    for (const v of Object.values(this.reg.villagers)) {
      if (!seen.has(v.uuid) && v.status !== "gone") { v.status = "gone"; report.gone++; }
    }
    this.reg.checks = [...(this.reg.checks ?? []), { at: new Date().toISOString(), by, ...report }].slice(-48);
    this.save();
    log("villagers", `${by} checked the town:`, JSON.stringify(report));
    return report;
  }

  summary(limit = 60) {
    return this.list().slice(0, limit).map((v) => `${v.name} the ${v.profession} (${v.house}${v.status && v.status !== "ok" ? `, ${v.status}` : ""})`).join("; ");
  }
  lastCheck() { return this.reg.checks?.at(-1) ?? null; }
}

module.exports = { Villagers };
