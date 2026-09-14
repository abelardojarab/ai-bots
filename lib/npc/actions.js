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


const LEDGER = new Set(["review", "social", "advice", "news", "path", "reroute", "move", "undo", "signposts", "repair", "animal", "carts", "maintenance", "makelabels", "harvest", "feed", "collect", "rename", "labels", "build", "design", "plant", "lights", "mural", "decorate", "path", "farm", "garden", "animals", "tame", "kindness",
  "learn", "improve", "villagers", "craft", "bake", "rounds", "storehouse", "remap", "play", "report"]);

const EXTRA = {
  // Player-requested server commands, limited to a safe list. Only humans can ask (never another NPC).
  admin(t) { return this.admin(t); },
  recoverbed(t) { return this.recoverBedTask(); },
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
  review(t) { return this.review(t); },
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
  play(t) {
    if (/\b(cart|minecart|wagon|train)\b/i.test(`${t.text} ${t.message}`)) {
      const npcsOnly = /\b(you guys|between (you|yourselves|them)|each other|without me|ai vs|vs ai|versus|against each other|yourselves|so i (can )?(see|watch)|watch you)\b/i.test(t.message ?? "");
      this.busy = { label: "playing minecart chase" };
      return D.carts.chase(this, npcsOnly ? null : t.player, npcsOnly);
    }
    const kind = /tag/.test(t.text || t.message) ? "tag" : "soccer";
    const npcsOnly = /\b(you guys|between (you|yourselves|them)|each other|without me|ai vs|vs ai|versus|against each other|yourselves|so i (can )?(see|watch)|watch you)\b/i.test(t.message ?? "");
    this.busy = { label: `playing ${kind}` };
    return kind === "tag" ? D.games.tag(this, npcsOnly ? null : t.player) : D.games.soccer(this, npcsOnly ? null : t.player, npcsOnly);
  },
  agenda(t) {
    const slot = t.slot;
    this.busy = { label: slot.label };
    const act = slot.do;
    if (act === "bake") return this.bake();
    if (act === "garden") return D.team.due(`garden`, D.behaviors.schedules.gardenMinutes) ? (D.team.mark("garden"), this.gardenCare()) : this.wander();
    if (act === "animals") return D.team.due(`animals`, D.behaviors.schedules.animalCareMinutes) ? (D.team.mark("animals"), this.animalCare()) : this.wander();
    if (act === "farm") return this.farm(true);
    if (act === "storehouse") return EXTRA.storehouse.call(this, t);
    if (act === "rounds") return this.wander();
    if (act === "craft") return this.craftChore();
    if (act === "home") return this.goHome();
    if (act === "visit") { const f = D.friendOf(this.name); return f ? this.kindness(f) : this.wander(); }
    return this.wander();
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
