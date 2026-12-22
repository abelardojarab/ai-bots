// City works: everything the NPCs make or change in town is a registered project (projects.json):
//   paths, buildings, decorations, reroutes and moves. Each project keeps its block changes (for undo) and what it
//   registered: places, doors, door labels, path blocks and street names. After every change the street signs and the
//   direction signposts at path intersections are refreshed so every label in town stays true.
const path = require("path");
const { log, sleep, rcon, readJSON, writeJSON, updateJSON } = require("./core");

const DATA = (f) => path.join(__dirname, "..", f);
const PROJECTS = DATA("projects.json"), STREETS = DATA("streets.json"), POSTS = DATA("signposts.json");
const LONDON = ["Montague Street", "Pall Mall", "Brook Street", "Oxford Street", "Regent Street", "Fleet Street", "The Strand", "Whitehall",
  "Piccadilly", "Savile Row", "Bond Street", "Jermyn Street", "Lauriston Gardens", "Brixton Road", "Wigmore Street", "Cavendish Square",
  "Lambeth Walk", "Waterloo Road", "Covent Garden", "Marylebone Road", "Aldersgate", "Cheapside", "Bishopsgate", "Holborn", "Euston Road",
  "Park Lane", "Grosvenor Square", "Bloomsbury Way", "Russell Square", "Gower Street", "Haymarket", "Northumberland Ave", "Blackfriars Lane",
  "Southwark Street", "Downing Street", "Queen Anne Street", "Harley Street", "Portman Square", "Dorset Street", "York Place",
  "Great Russell St", "Coram Street", "Kennington Road", "Camberwell Road", "Norwood Road", "Streatham Lane", "Pinchin Lane",
  "Upper Swandam Lane", "Serpentine Mews", "Briony Lodge Lane", "Saxe-Coburg Square", "Farringdon Street", "Poultry", "Ludgate Hill",
  "Chancery Lane", "Kingsway", "Drury Lane", "Bow Street", "Long Acre", "Carnaby Street", "Berkeley Square", "Curzon Street"];
const ARROWS = { 0: "↑", 1: "↗", 2: "→", 3: "↘", 4: "↓", 5: "↙", 6: "←", 7: "↖" };

// a place name short enough for a sign line next to an arrow (a line holds 15 characters; longer ones are cut off):
// filler words go first, then the first words become initials ("French Greenhouse" -> "F. Greenhouse")
function fitName(name, max = 13) {
  let words = String(name).split(/\s+/).filter(Boolean);
  if (words.join(" ").length > max) words = words.filter((w, i) => i === words.length - 1 || !/^(the|of|and|&|de|la|le)$/i.test(w));
  for (let i = 0; i < words.length - 1 && words.join(" ").length > max; i++) words[i] = `${words[i][0]}.`;
  return words.join(" ").slice(0, max);
}
const FACES = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
const key2 = (x, z) => `${x},${z}`;

class CityWorks {
  // mode "mock" (tests) keeps everything in memory: the live projects.json holds the undo data of every build
  constructor(D, mode = "live") {
    this.D = D;
    this.mock = mode === "mock";
    this.data = this.mock ? { nextId: 1, projects: [] } : readJSON(PROJECTS, { nextId: 1, projects: [] });
    this.streets = this.mock ? { streets: [] } : readJSON(STREETS, { streets: [] });
    this.posts = this.mock ? { posts: [] } : readJSON(POSTS, { posts: [] });
    this.busy = null;
  }
  save() { this.data.projects = this.data.projects.slice(-200); if (!this.mock) writeJSON(PROJECTS, this.data); }
  saveStreets() { if (!this.mock) writeJSON(STREETS, this.streets); }
  savePosts() { if (!this.mock) writeJSON(POSTS, this.posts); }

  // ---------------- projects ----------------
  create(npcName, kind, label, extra = {}) {
    const p = { id: this.data.nextId++, kind, label, by: npcName, at: new Date().toISOString(), status: "done", changes: [], places: [], doors: [], labels: [], pathCells: [], removedPathCells: [], ...extra };
    this.data.projects.push(p);
    this.save();
    return p;
  }
  get(id) { return this.data.projects.find((p) => p.id === id) ?? null; }
  // "the path to the stadium", "Pall Mall", "the cottage", or
  // nothing (= the newest project of this NPC, else of anyone, that is
  // no upkeep, such as a round of lantern repairs)
  find(text, npcName) {
    const q = String(text ?? "").toLowerCase().replace(/\b(the|my|your|last|that|this|please|undo|remove|take back)\b/g, " ").replace(/\s+/g, " ").trim();
    const live = this.data.projects.filter((p) => p.status === "done");
    if (q) {
      const hit = [...live].reverse().find((p) => [p.label, p.street, ...(p.places ?? [])].filter(Boolean).some((s) => s.toLowerCase().includes(q) || q.includes(s.toLowerCase())));
      if (hit) return hit;
    }
    const jobs = live.filter((p) => !p.upkeep);
    return jobs.findLast((p) => p.by === npcName) ?? jobs.at(-1) ?? null;
  }
  // Puts newKey for the place oldKey in every project, so that undo() and
  // moves still find a building that was renamed.
  renamePlace(oldKey, newKey) {
    for (const { places } of this.data.projects) {
      const index = places?.indexOf(oldKey);
      if (index >= 0) places[index] = newKey;
    }
    this.save();
  }
  list(n = 8) {
    return this.data.projects.filter((p) => p.status === "done").slice(-n).map((p) => `#${p.id} ${p.kind} "${p.label}" by ${p.by}${p.street ? ` (${p.street})` : ""}`).join("; ");
  }
  // every block job an NPC finishes (build, design, decorate, lights...) becomes an undoable project
  recordJob(npc, job) {
    if (!job?.changes?.length) return null;
    const kind = /path/.test(job.label) ? "path" : /house|cottage|cabin|manor|tower|ship|build|design|bridge|shop|hall/i.test(job.label) ? "building" : "decoration";
    const p = this.create(npc.name, kind, job.label,
      { changes: job.changes, upkeep: !!job.upkeep,
        stopped: !!job.stopped });
    npc.lastProjectId = p.id;
    return p;
  }

  // ---------------- paths ----------------
  pathSet() {
    const cells = readJSON(DATA("paths.json"), { cells: [] }).cells;
    const m = new Map();
    for (const [x, y, z] of cells) m.set(key2(x, z), y);
    return m;
  }
  // paths.json is shared by every NPC (and the survey): change it under its lock
  addPathCells(list, projectId) {
    for (const [x, , z] of list) this.D.routes.setCost(x, z, 1);
    return updateJSON(DATA("paths.json"), { cells: [] }, (f) => {
      const have = new Set(f.cells.map(([x, , z]) => key2(x, z)));
      for (const [x, y, z] of list) if (!have.has(key2(x, z))) { f.cells.push([x, y, z]); have.add(key2(x, z)); }
    });
  }
  removePathCells(list) {
    for (const [x, , z] of list) this.D.routes.setCost(x, z, 30);
    return updateJSON(DATA("paths.json"), { cells: [] }, (f) => {
      const drop = new Set(list.map(([x, , z]) => key2(x, z)));
      f.cells = f.cells.filter(([x, , z]) => !drop.has(key2(x, z)));
    });
  }
  nearestPathCell(from, maxR = 90, exclude = null) {
    const set = this.pathSet();
    let best = null, bd = Infinity;
    for (const [k, y] of set) {
      if (exclude?.has(k)) continue;
      const [x, z] = k.split(",").map(Number);
      const d = Math.abs(x - from.x) + Math.abs(z - from.z);
      if (d < bd && d <= maxR) { bd = d; best = { x, y, z }; }
    }
    return best;
  }

  // Lay a 3-wide dirt path along planned cells. Only grass/dirt with open sky is turned into path (never floors or buildings).
  async layCells(npc, cells, project, { fast = false } = {}) {
    const D = this.D;
    const done = new Set(), laid = [];
    let walkedAt = -99;
    if (!fast) await npc.hold("iron_shovel");
    for (let i = 0; i < cells.length; i++) {
      if (npc.cancel) break;
      const c = cells[i];
      if (!fast && i - walkedAt >= 5) { walkedAt = i; await npc.goTo(c.x + 0.5, c.y, c.z + 0.5, 2, 12000); }
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        const x = c.x + dx, z = c.z + dz, k = key2(x, z);
        if (done.has(k)) continue;
        done.add(k);
        let gy = null;
        for (const y of [c.y - 1, c.y, c.y - 2]) { const b = D.team.blockAt(x, y, z); if (b && /^(grass_block|dirt|coarse_dirt|podzol|rooted_dirt|mud)$/.test(b.name)) { gy = y; break; } }
        if (gy === null) continue;
        const above = D.team.blockAt(x, gy + 1, z);
        if (!above || !/^(air|short_grass|tall_grass|fern|light|.*flower.*|poppy|dandelion)$/.test(above.name)) continue;
        if (D.blocksDoorway(x, gy + 1, z) && !(dx === 0 && dz === 0)) continue;
        let roofed = false;
        for (let dy = 2; dy <= 6; dy++) { const a = D.team.blockAt(x, gy + dy, z); if (a && !/^(air|light)$/.test(a.name)) { roofed = true; break; } }
        if (roofed) continue;
        const prev = D.team.blockAt(x, gy, z);
        project.changes.push([x, gy, z, `minecraft:${prev.name}`]);
        if (above.name !== "air" && above.name !== "light") { project.changes.push([x, gy + 1, z, `minecraft:${above.name}`]); await rcon(`setblock ${x} ${gy + 1} ${z} minecraft:air`); }
        await rcon(`setblock ${x} ${gy} ${z} minecraft:dirt_path`);
        laid.push([x, gy, z]);
      }
      if (!fast && i % 2 === 0) npc.bot.swingArm();
    }
    if (!fast) await npc.hold("air");
    project.pathCells.push(...laid);
    await this.addPathCells(laid, project.id);
    return laid.length;
  }

  // plan through a list of points: [from, via..., to]
  planThrough(points) {
    const all = [];
    for (let i = 0; i + 1 < points.length; i++) {
      const r = this.D.routes.plan(points[i], points[i + 1]);
      if (!r) return null;
      all.push(...(i ? r.cells.slice(1) : r.cells));
    }
    return all;
  }

  async newPath(npc, { from, to, via = [], label, fast = false, straight = null }) {
    const D = this.D;
    let cells = straight ?? this.planThrough([from, ...via, to]);
    if (!cells?.length) return { ok: false, why: "I couldn't plan a way through there" };
    const p = this.create(npc.name, "path", label, { status: "building" });
    const n = await this.layCells(npc, cells, p, { fast });
    p.status = "done";
    this.save();
    const streets = await this.refreshStreets({ projectId: p.id });
    p.street = streets.named.find((s) => s.project === p.id)?.name ?? streets.touched[0] ?? null;
    this.save();
    D.routes.saveGrid();
    this.requestRemap();
    await this.refreshSignposts();
    D.team.addWork({ by: npc.name, type: "path", label: `laid ${label}${p.street ? ` (${p.street})` : ""}: ${n} path blocks`, status: "done", x: from.x, z: from.z });
    return { ok: true, project: p, blocks: n };
  }

  // ---------------- buildings: register doors, labels, path connection, streets, signposts ----------------
  async registerBuilding(npc, { projectId, placeKey, bbox, title }) {
    const D = this.D;
    const p = this.get(projectId) ?? this.create(npc.name, "building", title ?? placeKey);
    if (placeKey && !p.places.includes(placeKey)) p.places.push(placeKey);
    p.bbox = bbox;
    // doors inside the footprint
    const doorsFile = { doors: [] };
    const have = new Set();
    const st = (b) => `minecraft:${b.name}[${Object.entries(b.getProperties()).map(([k, v]) => `${k}=${v}`).join(",")}]`;
    const found = [];
    for (let x = bbox.x1 - 1; x <= bbox.x2 + 1; x++) for (let z = bbox.z1 - 1; z <= bbox.z2 + 1; z++) for (let y = bbox.y1; y <= bbox.y2; y++) {
      const b = D.team.blockAt(x, y, z);
      if (!b || !/_door$/.test(b.name) || b.name === "iron_door" || b.getProperties().half !== "lower") continue;
      const up = D.team.blockAt(x, y + 1, z);
      const d = { x, y, z, facing: b.getProperties().facing, lower: st(b), upper: up && /_door$/.test(up.name) ? st(up) : null, project: p.id };
      found.push(d);
      if (!have.has(`${x},${y},${z}`)) doorsFile.doors.push(d);
    }
    await updateJSON(DATA("doors.json"), { doors: [] }, (f) => { const known = new Set(f.doors.map((d) => `${d.x},${d.y},${d.z}`)); for (const d of doorsFile.doors) if (!known.has(`${d.x},${d.y},${d.z}`)) f.doors.push(d); });
    p.doors = found.map((d) => [d.x, d.y, d.z]);
    // door labels in the town style
    const newLabels = npc.labelsForDoors ? await npc.labelsForDoors(found, { place: placeKey, title }) : [];
    for (const l of newLabels) { l.project = p.id; l.group = "door"; D.labels.data.labels.push(l); p.labels.push([l.x, l.y, l.z]); }
    D.labels.save();
    for (const l of newLabels) await D.labels.place(l);
    // connect the front door to the nearest path
    // a door's facing says nothing about which side is the street (an entrance door faces into the building): the
    // front is the side of the door that is outside the footprint, or further from its middle
    const front = found[0] ? (() => {
      const d = found[0], [fx, fz] = FACES[d.facing] ?? [0, 0];
      const cx = (bbox.x1 + bbox.x2) / 2, cz = (bbox.z1 + bbox.z2) / 2;
      const c = [1, -1].map((k) => ({ x: d.x + fx * 2 * k, y: d.y, z: d.z + fz * 2 * k }));
      return Math.hypot(c[0].x - cx, c[0].z - cz) >= Math.hypot(c[1].x - cx, c[1].z - cz) ? c[0] : c[1];
    })() : null;
    let connected = 0;
    if (front) {
      const target = this.nearestPathCell(front, 120);
      if (target && Math.abs(target.x - front.x) + Math.abs(target.z - front.z) > 2) {
        const cells = D.routes.plan(front, { x: target.x, z: target.z });
        if (cells) connected = await this.layCells(npc, cells.cells, p, { fast: true });
      }
    }
    this.save();
    await this.refreshStreets({ projectId: p.id });
    this.requestRemap();
    await this.refreshSignposts();
    return { doors: found.length, labels: newLabels.length, pathBlocks: connected };
  }

  // ---------------- undo ----------------
  async undo(npc, p) {
    const D = this.D;
    if (!p || p.status !== "done") return { ok: false, why: "nothing to undo" };
    p.status = "undoing"; this.save();
    for (let i = p.changes.length - 1; i >= 0; i--) {
      const [x, y, z, prev] = p.changes[i];
      await rcon(`setblock ${x} ${y} ${z} ${prev}`);
      if (i % 40 === 0) await sleep(20);
    }
    // registrations
    for (const key of p.places ?? []) {
      delete D.places.places[key];
      const index = D.behaviors.mainPlaces.indexOf(key);
      if (index >= 0) D.behaviors.mainPlaces.splice(index, 1);
    }
    if (p.places?.length) { D.savePlaces(); D.saveBehaviors(); }
    if (p.labels?.length) {
      const drop = new Set(p.labels.map((a) => a.join(",")));
      for (const l of D.labels.data.labels.filter((l) => drop.has(`${l.x},${l.y},${l.z}`) || l.project === p.id)) {
        await rcon(`setblock ${l.x} ${l.y} ${l.z} minecraft:air`);
        if (l.post) await rcon(`setblock ${l.x} ${l.y - 1} ${l.z} minecraft:air`);
      }
      D.labels.data.labels = D.labels.data.labels.filter((l) => !(drop.has(`${l.x},${l.y},${l.z}`) || l.project === p.id));
      D.labels.save();
    }
    if (p.doors?.length) {
      const drop = new Set(p.doors.map((a) => a.join(",")));
      await updateJSON(DATA("doors.json"), { doors: [] }, (f) => { f.doors = f.doors.filter((d) => !drop.has(`${d.x},${d.y},${d.z}`)); });
    }
    if (p.pathCells?.length) await this.removePathCells(p.pathCells);
    if (p.removedPathCells?.length) await this.addPathCells(p.removedPathCells, p.id);
    if (p.kind === "reroute" && p.oldStreetCells) { const s = this.streets.streets.find((x) => x.name === p.street); if (s) { s.cells = p.oldStreetCells; this.saveStreets(); } }
    D.state.claims = D.state.claims.filter((c) => !(c.project === p.id || (c.by === p.by && c.undoLabel === p.label)));
    if (p.home && D.state.houses[p.by]?.project === p.id) delete D.state.houses[p.by];
    D.saveState();
    p.status = "undone"; p.undoneAt = new Date().toISOString(); p.undoneBy = npc.name;
    this.save();
    await this.refreshStreets({});
    this.requestRemap();
    await this.refreshSignposts();
    D.team.addWork({ by: npc.name, type: "undo", label: `undid #${p.id} ${p.label}`, status: "done" });
    return { ok: true, project: p };
  }

  // ---------------- reroute a street ----------------
  async reroute(npc, street, via = [], { fast = false } = {}) {
    const D = this.D;
    const cells = street.cells;
    if (cells.length < 4) return { ok: false, why: "that street is too short to reroute" };
    // its two ends: the pair of cells farthest apart
    let a = cells[0], b = cells[0], bd = -1;
    for (const c of cells) { const d = Math.abs(c[0] - cells[0][0]) + Math.abs(c[2] - cells[0][2]); if (d > bd) { bd = d; a = c; } }
    bd = -1;
    for (const c of cells) { const d = Math.abs(c[0] - a[0]) + Math.abs(c[2] - a[2]); if (d > bd) { bd = d; b = c; } }
    const p = this.create(npc.name, "reroute", `reroute of ${street.name}`, { street: street.name, status: "building" });
    // take up the old street (only blocks that are still dirt path and not part of another street)
    const others = new Set(this.streets.streets.filter((s) => s !== street).flatMap((s) => s.cells.map((c) => key2(c[0], c[2]))));
    const removed = [];
    if (!fast) await npc.hold("iron_shovel");
    for (const [x, y, z] of cells) {
      if (others.has(key2(x, z))) continue;
      const blk = D.team.blockAt(x, y, z);
      if (blk?.name !== "dirt_path") continue;
      p.changes.push([x, y, z, "minecraft:dirt_path"]);
      await rcon(`setblock ${x} ${y} ${z} minecraft:grass_block`);
      removed.push([x, y, z]);
      D.routes.setCost(x, z, 60);   // steer the new route away from the old one
    }
    p.removedPathCells = removed;
    p.oldStreetCells = street.cells.map((c) => c.slice());
    await this.removePathCells(removed);
    const planned = this.planThrough([{ x: a[0], z: a[2] }, ...via, { x: b[0], z: b[2] }]);
    if (!planned) {
      // put the old street back if there is no new way
      for (const [x, y, z] of removed) await rcon(`setblock ${x} ${y} ${z} minecraft:dirt_path`);
      await this.addPathCells(removed, p.id);
      p.status = "failed"; this.save();
      return { ok: false, why: "I couldn't find another way for it, so I left it as it was" };
    }
    // the removed blocks came back as grass in the change log order: record them as "grass -> path" for the new ones
    const n = await this.layCells(npc, planned, p, { fast });
    // the street keeps its name on its new cells
    street.cells = p.pathCells.slice();
    street.rerouted = new Date().toISOString();
    p.status = "done";
    this.save(); this.saveStreets();
    await this.refreshStreets({ keepNames: true });
    D.routes.saveGrid();
    this.requestRemap();
    await this.refreshSignposts();
    D.team.addWork({ by: npc.name, type: "reroute", label: `rerouted ${street.name} (${removed.length} old blocks up, ${n} new)`, status: "done" });
    return { ok: true, project: p, removed: removed.length, laid: n };
  }

  requestRemap() {
    const t = this.D.team, S = this.D.behaviors.schedules;
    t.schedule.remap = Date.now() - (S.remapHours * 60 - 15) * 60000;   // a teammate re-surveys the roads within ~15 minutes
  }

  // ---------------- street names ----------------
  // Split the path network into streets between intersections; unnamed pieces get a London name and a street sign.
  async refreshStreets({ projectId = null, keepNames = true } = {}) {
    const D = this.D;
    const set = this.pathSet();
    const junctions = this.junctions(set).map((j) => j.c);
    const nearJ = (x, z) => junctions.some((j) => Math.abs(j.x - x) <= 3 && Math.abs(j.z - z) <= 3);
    const seen = new Set(), segments = [];
    for (const [k] of set) {
      if (seen.has(k)) continue;
      const [x0, z0] = k.split(",").map(Number);
      if (nearJ(x0, z0)) continue;
      const seg = [], stack = [[x0, z0]];
      seen.add(k);
      while (stack.length) {
        const [x, z] = stack.pop();
        seg.push([x, set.get(key2(x, z)), z]);
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
          const nk = key2(x + dx, z + dz);
          if (!set.has(nk) || seen.has(nk) || nearJ(x + dx, z + dz)) continue;
          seen.add(nk); stack.push([x + dx, z + dz]);
        }
      }
      if (seg.length >= 12) segments.push(seg);
    }
    const old = this.streets.streets;
    const used = new Set(old.map((s) => s.name));
    const stations = new Set(Object.values(D.behaviors.stationNames ?? {}));
    const next = [], named = [], touched = [];
    for (const seg of segments) {
      const keys = new Set(seg.map((c) => key2(c[0], c[2])));
      // an existing street that shares most cells keeps its name
      let best = null, bs = 0;
      for (const s of old) { const shared = s.cells.filter((c) => keys.has(key2(c[0], c[2]))).length; if (shared > bs) { bs = shared; best = s; } }
      if (best && keepNames && bs >= Math.min(6, seg.length / 3) && !next.some((n) => n.name === best.name)) {
        next.push({ ...best, cells: seg });
        if (projectId) touched.push(best.name);
        continue;
      }
      const name = LONDON.find((n) => !used.has(n) && !stations.has(n)) ?? `Lane ${next.length + 1}`;
      used.add(name);
      const s = { name, cells: seg, at: new Date().toISOString(), project: projectId };
      next.push(s); named.push(s);
    }
    // signs: remove signs of streets that are gone, place signs for new ones
    const nextNames = new Set(next.map((s) => s.name));
    for (const s of old) if (!nextNames.has(s.name) || (s.sign && !next.find((n) => n.name === s.name)?.sign)) await this.removeLabel(`street:${s.name}`);
    for (const s of next) {
      const mid = s.cells[Math.floor(s.cells.length / 2)];
      if (s.sign && s.cells.some((c) => Math.abs(c[0] - s.sign.x) <= 2 && Math.abs(c[2] - s.sign.z) <= 2)) continue;
      await this.removeLabel(`street:${s.name}`);
      const spot = this.signSpot(mid[0], mid[1] + 1, mid[2], set);
      if (!spot) { s.sign = null; continue; }
      const l = { kind: "standing", post: true, rotation: spot.rotation, x: spot.x, y: spot.y + 1, z: spot.z, place: `street:${s.name}`, title: s.name, subtitle: "", group: "street" };
      D.labels.data.labels.push(l);
      s.sign = { x: l.x, y: l.y, z: l.z };
      await D.labels.place(l);
    }
    D.labels.save();
    this.streets.streets = next;
    this.saveStreets();
    return { named, touched, total: next.length };
  }
  async removeLabel(place) {
    const D = this.D;
    const hits = D.labels.data.labels.filter((l) => l.place === place);
    for (const l of hits) {
      await rcon(`execute if block ${l.x} ${l.y} ${l.z} #minecraft:all_signs run setblock ${l.x} ${l.y} ${l.z} minecraft:air`);
      if (l.post) await rcon(`execute if block ${l.x} ${l.y - 1} ${l.z} minecraft:dark_oak_fence run setblock ${l.x} ${l.y - 1} ${l.z} minecraft:air`);
    }
    if (hits.length) { D.labels.data.labels = D.labels.data.labels.filter((l) => l.place !== place); D.labels.save(); }
  }
  // a free grass spot beside a path cell for a sign post (feet level y)
  signSpot(x, y, z, set) {
    const D = this.D;
    for (let r = 1; r <= 3; r++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
      const sx = x + dx, sz = z + dz;
      if (set.has(key2(sx, sz))) continue;
      const ground = D.team.blockAt(sx, y - 1, sz), feet = D.team.blockAt(sx, y, sz), head = D.team.blockAt(sx, y + 1, sz), top = D.team.blockAt(sx, y + 2, sz);
      if (!ground || ground.boundingBox !== "block" || !/^(air|short_grass)$/.test(feet?.name ?? "") || head?.name !== "air" || top?.name !== "air") continue;
      if (D.blocksDoorway(sx, y, sz) || D.labels.data.labels.some((l) => Math.abs(l.x - sx) <= 1 && Math.abs(l.z - sz) <= 1 && Math.abs(l.y - y) <= 3)) continue;
      // face the path
      const ang = Math.atan2(dx, -dz);   // sign faces back toward the path
      const rotation = ((Math.round((ang / (2 * Math.PI)) * 16) % 16) + 16) % 16;
      return { x: sx, y, z: sz, rotation };
    }
    return null;
  }

  // ---------------- direction signposts ----------------
  // Intersections of the path network. Two detectors are merged so both wide (3-block) roads and thin 1-block paths
  // count: rays at fixed distances, and "arms" crossing a square ring around the cell.
  junctions(set) {
    const D = this.D;
    const has = (x, z) => set.has(key2(x, z));
    const skip = (x, z) => !D.insideCity(x, z) || (D.behaviors.freeRoam ?? []).some((r) => r.x1 !== undefined && !/ocean district/i.test(r.name ?? "") && x >= r.x1 && x <= r.x2 && z >= r.z1 && z <= r.z2);
    const rayArms = (x, z, radii) => {
      const ANG = 16, hits = [];
      for (let a = 0; a < ANG; a++) { const th = (a / ANG) * 2 * Math.PI; hits.push(radii.every((r) => has(Math.round(x + Math.cos(th) * r), Math.round(z + Math.sin(th) * r)))); }
      if (hits.every(Boolean)) return 0;
      let arms = 0;
      for (let a = 0; a < ANG; a++) if (hits[a] && !hits[(a + ANG - 1) % ANG]) arms++;
      return arms;
    };
    const ringArms = (x, z, R) => {
      const ring = [];
      for (let i = -R; i <= R; i++) ring.push([x + i, z - R]);
      for (let i = -R + 1; i <= R; i++) ring.push([x + R, z + i]);
      for (let i = R - 1; i >= -R; i--) ring.push([x + i, z + R]);
      for (let i = R - 1; i >= -R + 1; i--) ring.push([x - R, z + i]);
      const on = ring.map(([a, b]) => has(a, b));
      if (on.every(Boolean)) return 0;
      let arms = 0;
      for (let i = 0; i < on.length; i++) if (on[i] && !on[(i + on.length - 1) % on.length]) arms++;
      return arms;
    };
    const cand = [];
    for (const [k] of set) {
      const [x, z] = k.split(",").map(Number);
      if (skip(x, z)) continue;
      const ray = Math.min(rayArms(x, z, [3, 5]), 6), ring = Math.min(ringArms(x, z, 2), ringArms(x, z, 4));
      if (ray < 3 && ring < 3) continue;
      let around = 0;
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (has(x + dx, z + dz)) around++;
      cand.push({ c: { x, y: set.get(k), z }, score: Math.max(ray, ring) * 20 + around });
    }
    cand.sort((a, b) => b.score - a.score);
    const out = [];
    for (const j of cand) {
      if (out.some((o) => Math.max(Math.abs(o.c.x - j.c.x), Math.abs(o.c.z - j.c.z)) < 9)) continue;
      out.push(j);
      if (out.length >= 60) break;
    }
    return out;
  }
  destinations() {
    const D = this.D;
    const cfg = D.behaviors.signposts ?? {};
    const all = D.allPlaces();
    const names = cfg.names ?? {};
    const out = [];
    for (const k of cfg.destinations ?? []) {
      const own = k.match(/^([a-z]+) house$/);
      let p = all[k];
      if (own && D.state.houses[titleCaseName(own[1])]) p = D.houseEntrance(D.state.houses[titleCaseName(own[1])]);
      if (!p) continue;
      out.push({ key: k, name: names[k] ?? k.replace(/\b[a-z]/g, (c) => c.toUpperCase()), x: p.x, z: p.z });
    }
    return out;
  }
  // distance field (Dijkstra over the walk grid) from a destination
  field(dest) {
    const g = this.D.routes.grid;
    const t = this.D.routes.nearestWalkable(dest.x, dest.z, 8);
    if (!g || !t) return null;
    const N = g.w * g.h, dist = new Float64Array(N).fill(Infinity), done = new Uint8Array(N);
    const heap = [];
    const push = (i, d) => { heap.push([d, i]); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (heap[p][0] <= heap[c][0]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; c = p; } };
    const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; c = m; } } return top; };
    const ti = this.D.routes.idx(t.x, t.z);
    dist[ti] = 0; push(ti, 0);
    const DIRS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]];
    while (heap.length) {
      const [d, i] = pop();
      if (done[i]) continue;
      done[i] = 1;
      const x = i % g.w, z = (i / g.w) | 0;
      for (const [dx, dz, len] of DIRS) {
        const nx = x + dx, nz = z + dz;
        if (nx < 0 || nz < 0 || nx >= g.w || nz >= g.h) continue;
        const ni = nz * g.w + nx;
        if (done[ni] || g.cost[ni] <= 0 || Math.abs(g.y[ni] - g.y[i]) > 1) continue;
        if (dx && dz && (g.cost[z * g.w + nx] <= 0 || g.cost[nz * g.w + x] <= 0)) continue;
        const nd = d + len * g.cost[ni];
        if (nd < dist[ni]) { dist[ni] = nd; push(ni, nd); }
      }
    }
    return dist;
  }
  // the compass direction (0..7, 0 = north) you set off in from (x,z) to follow the best route
  heading(dist, x, z) {
    const g = this.D.routes.grid, R = this.D.routes;
    let i = R.idx(x, z);
    if (i < 0 || !Number.isFinite(dist[i])) return null;
    const sx = x, sz = z;
    for (let step = 0; step < 10; step++) {
      const cx = i % g.w, cz = (i / g.w) | 0;
      let best = i;
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        const nx = cx + dx, nz = cz + dz;
        if (nx < 0 || nz < 0 || nx >= g.w || nz >= g.h) continue;
        const ni = nz * g.w + nx;
        if (dist[ni] < dist[best]) best = ni;
      }
      if (best === i) break;
      i = best;
    }
    const ex = i % g.w + g.x1, ez = ((i / g.w) | 0) + g.z1;
    if (ex === sx && ez === sz) return null;
    const ang = Math.atan2(ex - sx, -(ez - sz));   // 0 = north, clockwise
    return ((Math.round(ang / (Math.PI / 4)) % 8) + 8) % 8;
  }

  async refreshSignposts() {
    const D = this.D;
    if (!D.routes.grid || this.refreshing) return { posts: this.posts.posts.length };
    this.refreshing = true;
    try {
      const set = this.pathSet();
      const junctions = this.junctions(set);
      const dests = this.destinations();
      const fields = [];
      for (const d of dests) { fields.push(this.field(d)); await sleep(5); }
      const posts = [];
      for (const j of junctions) {
        const { x, z } = j.c;
        const lines = [];
        dests.forEach((d, n) => {
          const f = fields[n];
          if (!f) return;
          const i = D.routes.idx(x, z);
          if (i < 0 || !Number.isFinite(f[i]) || f[i] < 14) return;
          const h = this.heading(f, x, z);
          if (h === null) return;
          lines.push({ h, name: d.name, dist: f[i] });
        });
        if (lines.length < 2) continue;
        const spot = this.postSpot(x, j.c.y + 1, z, set);
        if (!spot) continue;
        lines.sort((a, b) => a.h - b.h || a.dist - b.dist);
        const signs = [];
        const faces = ["north", "east", "south", "west"];
        for (let s = 0; s * 4 < lines.length && s < 8; s++) {
          const face = faces[s % 4], level = s < 4 ? 2 : 1;
          const [fx, fz] = FACES[face];
          // the reader looks at this sign facing the opposite way; arrows are relative to what they see
          const lookH = { north: 4, south: 0, east: 6, west: 2 }[face];
          const chunk = lines.slice(s * 4, s * 4 + 4).map((l) => `${ARROWS[(l.h - lookH + 8) % 8]} ${fitName(l.name)}`);
          signs.push({ kind: "wall", facing: face, x: spot.x + fx, y: spot.y + level, z: spot.z + fz, lines: chunk, group: "signpost", place: `signpost:${spot.x},${spot.z}` });
        }
        posts.push({ x: spot.x, y: spot.y, z: spot.z, junction: [x, z], signs });
      }
      // replace changed posts only
      const same = (a, b) => a.x === b.x && a.z === b.z && JSON.stringify(a.signs.map((s) => s.lines)) === JSON.stringify(b.signs.map((s) => s.lines));
      for (const o of this.posts.posts) {
        if (posts.some((n) => same(n, o))) continue;
        for (const s of o.signs) await rcon(`execute if block ${s.x} ${s.y} ${s.z} #minecraft:all_signs run setblock ${s.x} ${s.y} ${s.z} minecraft:air`);
        await rcon(`fill ${o.x} ${o.y} ${o.z} ${o.x} ${o.y + 2} ${o.z} minecraft:air replace minecraft:dark_oak_log`);
        if (!posts.some((n) => n.x === o.x && n.z === o.z)) await rcon(`execute if block ${o.x} ${o.y + 3} ${o.z} minecraft:lantern run setblock ${o.x} ${o.y + 3} ${o.z} minecraft:air`);
      }
      D.labels.data.labels = D.labels.data.labels.filter((l) => l.group !== "signpost");
      let placed = 0;
      for (const p of posts) {
        const existed = this.posts.posts.some((o) => same(p, o));
        if (!existed) {
          await rcon(`fill ${p.x} ${p.y} ${p.z} ${p.x} ${p.y + 2} ${p.z} minecraft:dark_oak_log`);
          await rcon(`setblock ${p.x} ${p.y + 3} ${p.z} minecraft:lantern`);
          placed++;
        }
        for (const s of p.signs) { D.labels.data.labels.push(s); if (!existed) await D.labels.place(s); }
      }
      D.labels.save();
      this.posts = { at: new Date().toISOString(), posts };
      this.savePosts();
      log("works", `signposts: ${posts.length} at intersections (${placed} new or changed), ${dests.length} destinations`);
      return { posts: posts.length, placed };
    } finally { this.refreshing = false; }
  }
  postSpot(x, y, z, set) {
    const D = this.D;
    for (let r = 2; r <= 5; r++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
      const sx = x + dx, sz = z + dz;
      if (set.has(key2(sx, sz))) continue;
      // the post and the 4 cells around it at sign height must be free, and not in front of any door
      let ok = true;
      const ground = D.team.blockAt(sx, y - 1, sz);
      if (!ground || ground.boundingBox !== "block") continue;
      for (let dy = 0; dy <= 3 && ok; dy++) { const b = D.team.blockAt(sx, y + dy, sz); if (!b || !/^(air|short_grass|tall_grass)$/.test(b.name)) ok = false; }
      for (const [fx, fz] of Object.values(FACES)) for (const dy of [1, 2]) { const b = D.team.blockAt(sx + fx, y + dy, sz + fz); if (!b || b.name !== "air") ok = false; }
      if (!ok || D.blocksDoorway(sx, y, sz)) continue;
      if (D.labels.data.labels.some((l) => l.group !== "signpost" && Math.abs(l.x - sx) <= 1 && Math.abs(l.z - sz) <= 1)) continue;
      return { x: sx, y, z: sz };
    }
    return null;
  }
  summary() {
    const s = this.streets.streets.map((x) => x.name);
    return `Streets (${s.length}): ${s.slice(0, 25).join(", ")}${s.length > 25 ? "..." : ""}. Direction signposts at ${this.posts.posts.length} intersections. Recent city works: ${this.list(6) || "none"}.`;
  }
}
function titleCaseName(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

module.exports = { CityWorks, LONDON, fitName, pathKey: key2 };
