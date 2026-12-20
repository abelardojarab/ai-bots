// Subsystem module for NPC behaviors
const path = require("path");
const { Vec3 } = require("vec3");
const { goals } = require("mineflayer-pathfinder");
const { log, sleep, withTimeout, rcon, locate, chatLLM, webSearch, webFetch, readJSON, writeJSON } = require("../core");
const { viewOf, areaReport, dir } = require("../perception");
const crafting = require("../crafting");
const store = require("../storehouse");
const { getContext } = require("../context");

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


const LEDGER = new Set(["mapinside", "schematic", "fish", "fishing", "helpkid", "mentor", "childcare", "training", "review", "social", "advice", "news", "path", "reroute", "move", "undo", "signposts", "repair", "animal", "carts", "maintenance", "makelabels", "harvest", "feed", "collect", "rename", "labels", "build", "design", "plant", "lights", "mural", "decorate", "farm", "garden", "animals", "tame", "kindness",
  "learn", "improve", "villagers", "craft", "bake", "rounds", "storehouse", "remap", "play", "report", "goto", "come", "tp", "tpto", "lead", "follow", "emote", "look", "stock", "give", "recoverbed", "penmaintenance", "recoverbees", "relabel", "topath", "event", "ops"]);

const EXTRA = {
  patrol(t) { return this.nightPatrol({ max: Number(t.max) || 8 }); },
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
  // Player-requested server commands, limited to a safe list. Only humans can ask (never another NPC).
  admin(t) { return this.admin(t); },
  recoverbed(t) { return this.recoverBedTask(); },
  mapinside(t) { return this.mapInside(t.text || t.arg || ""); },
  async schematic(t) {
    const S = require("../schematics"), fp = require("../floorplan");
    const arg = String(t.text || t.arg || "list").trim();
    const [verb, ...rest] = arg.split(/\s+/);
    const what = rest.join(" ");
    if (/^find|search|browse$/i.test(verb)) {
      this.busy = { label: `browsing for ${what || "village house"} schematics` };
      const hits = (await S.find(what || "village house", 5)).filter((h) => h.url);
      if (!hits.length) return this.say("I couldn't reach the schematic sites right now.");
      await this.say(`Found these ${what || "village house"} builds: ${hits.slice(0, 6).map((h, i) => `${i + 1}) ${h.title} - ${h.url}`).join("  ")}. Those sites only let a person download, so grab the .schem/.litematic/.nbt file and drop it in the bots' schematics/inbox folder, then tell me "schematic import".`);
      return `${hits.length} found`;
    }
    if (/^import$/i.test(verb)) {
      this.busy = { label: "importing schematics" };
      const res = /^https?:\/\//.test(what) ? [await S.importUrl(what).catch((e) => ({ name: what, error: e.message }))] : await S.importInbox();
      if (!res.length) return this.say(`The inbox (${S.INBOX.replace("/app/", "")}) is empty - drop .schem, .litematic, .nbt or .mcstructure files there first.`);
      await this.say(res.map((r) => r.error ? `${r.name}: couldn't import (${r.error})` : `${r.name}: ${r.size.join("x")}, ${r.blocks} blocks, ${r.floors} floor(s)${r.problems.length ? ` - careful: ${r.problems.slice(0, 2).join("; ")}` : ""}. Build it with "build ${r.name}".`).join(" | "));
      return `${res.filter((r) => !r.error).length} imported`;
    }
    if (/^check$/i.test(verb)) {
      const m = S.list().find((x) => x.name === what.toLowerCase().replace(/\s+/g, "_")) ?? S.list().find((x) => x.name.includes(what.toLowerCase().replace(/\s+/g, "_")));
      const plan = m ? null : fp.load(what);
      return this.say(m ? `${m.name} (${m.style}, from ${m.source}): ${m.size.join("x")}, ${m.blocks} blocks. ${m.floorPlan}` : plan ? fp.summary(plan, plan.name) : `I have no blueprint or floor plan called "${what}".`);
    }
    const all = S.list().filter((x) => !what || x.name.includes(what.toLowerCase().replace(/\s+/g, "_")) || String(x.style).includes(what.toLowerCase()));
    const groups = {};
    for (const x of all) (groups[x.style] ??= []).push(x.name);
    return this.say(all.length ? `Ready-made blueprints (${all.length}): ${Object.entries(groups).map(([k, v]) => `${k}: ${v.slice(0, 12).join(", ")}${v.length > 12 ? ` +${v.length - 12} more` : ""}`).join(" | ")}` : "No imported blueprints yet.");
  },
  fish(t) {
    const mins = Number(String(t.text || "").match(/(\d+)/)?.[1] ?? 1);
    this.busy = { label: "fishing at the harbor pier" };
    return this.goFishing(mins);
  },
  helpkid(t) { this.busy = { label: `looking after baby villager ${t.villager || "kid"}` }; return this.careForKid(t); },
  relax(t) { return this.leisure(t); },
  leisure(t) { return this.leisure(t); },
  nation(t) { return this.say(D.nation ? D.nation.dashboard() : "No nation dashboard yet."); },
  lessons(t) { const s = D.lessons?.summary(6); return this.say(s ? `What we learned from our mistakes:\n${s}` : "No lessons yet - nothing has gone wrong worth remembering!"); },
  farm(t) { this.busy = { label: "tending crops, fertilizing and harvesting" }; return this.farmCare(); },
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
  advice(t) { return this.advice(t); },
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
  tame(t) { this.busy = { label: "taming horses" }; return this.tameHorse().then((r) => r ?? this.say("I couldn't find any wild horses nearby.")); },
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
    let id = null;
    if (LEDGER.has(t.type)) {
      const pos = D.team.snapshot.players[t.player] ?? this.bot.entity?.position;
      id = D.team.addWork({ by: this.name, type: t.type, label: `${t.type}${t.text ? ` ${t.text}` : ""}${t.friend ? ` for ${t.friend}` : ""}`.slice(0, 80),
        player: t.player, agenda: !!t.agenda, ...(pos ? { x: Math.floor(pos.x), z: Math.floor(pos.z) } : {}) });
    }
    try {
      const handler = EXTRA[t.type];
      const res = handler ? await handler.call(this, t) : await D.baseRunTask.call(this, t);
      if (id) D.team.updateWork(id, { status: this.cancel ? "stopped" : "done", ...(typeof res === "string" ? { result: res.slice(0, 120) } : {}) });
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
  EXTRA,
  actionMethods,
};
