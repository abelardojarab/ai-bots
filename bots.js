// Main entry point for AI NPC players on the Minecraft server.
// Connects via ViaProxy (26.1 -> 26.2 server), coordinates team subsystems, and manages bot lifecycles.
const fs = require("fs");
const path = require("path");
const dns = require("dns");
const mineflayer = require("mineflayer");
const { pathfinder, Movements, goals } = require("mineflayer-pathfinder");
let pvpPlugin = null, collectBlockPlugin = null;
try { pvpPlugin = require("mineflayer-pvp").plugin; } catch (e) { log("main", "mineflayer-pvp unavailable:", e.message); }
try { collectBlockPlugin = require("mineflayer-collectblock").plugin; } catch (e) { log("main", "mineflayer-collectblock unavailable:", e.message); }
const { Vec3 } = require("vec3");

const core = require("./lib/core");
const { NPCS, llmOf } = require("./lib/npcs");
const { log, sleep, withTimeout, rcon, readJSON, writeJSON } = core;
const SECRETS = require("/secrets/secrets.js");

process.on("unhandledRejection", (e) => log("main", "unhandledRejection:", e?.message ?? e));
process.on("uncaughtException", (e) => log("main", "uncaughtException:", e?.message ?? e));

const PROXY_HOST = process.env.PROXY_HOST || "viaproxy";
const PROXY_PORT = Number(process.env.PROXY_PORT || 25568);
const CLIENT_VERSION = process.env.CLIENT_VERSION || "26.1";
const STATE_PATH = path.join(__dirname, "state.json");
const UNDO_DIR = __dirname;

const BOTS = NPCS.map((n) => ({
  ...n,
  pitch: n.voicePitch ?? 1,
  llm: llmOf(n, SECRETS),
}));
const BOT_NAMES = new Set(BOTS.map((b) => b.name.toLowerCase()));
// helper bots that are not people (botbuilder: the Minecraft MCP, whose orders
// in chat the NPCs follow: lib/operators.js)
const HUMAN_EXCLUDE = new Set(["surveyor", "botbuilder"]);
const HOSTILE_GROUPS = [
  "#minecraft:undead", "minecraft:creeper", "minecraft:spider", "minecraft:cave_spider", "minecraft:witch",
  "minecraft:slime", "#minecraft:illager", "minecraft:vex", "minecraft:ravager", "minecraft:silverfish",
  "minecraft:breeze", "minecraft:bogged"
];

// ---------- persistent state (houses, claims) ----------
let state = { houses: {}, claims: [] };
try {
  state = { ...state, ...readJSON(STATE_PATH, {}) };
} catch {}
function saveState() {
  writeJSON(STATE_PATH, state);
}

// ---------- shared context & places ----------
const { TownContext } = require("./lib/context");
const { joinCommands } = require("./lib/operators");
const { LoginGuard } = require("./lib/loginguard");
const { PlacesManager } = require("./lib/places");
const { houseEntrance, STYLES, constructionMethods, buildStyle,
} = require("./lib/construction");

const placesMgr = new PlacesManager({
  filePath: path.join(__dirname, "places.json"),
  state,
  houseEntrance,
});
fs.watchFile(placesMgr.filePath, { interval: 5000 }, () => placesMgr.load());

// skills summary helper
let skillLib = null;
const skills = () => (skillLib ??= new (require("./lib/skills").Skills)({}, state.skills ?? {}));
function skillsSummary() { return skills().summary(25); }

// ---------- AiBot class ----------
class AiBot {
  constructor(cfg, ctx) {
    this.cfg = cfg;
    this.name = cfg.name;
    this.ctx = ctx;
    this.queue = [];
    this.running = false;
    this.busy = null;
    this.cancel = false;
    this.lastChatAt = 0;
    this.connect();
  }

  connect() {
    const bot = mineflayer.createBot({
      host: PROXY_HOST, port: PROXY_PORT, username: this.name,
      version: CLIENT_VERSION, auth: "offline", checkTimeoutInterval: 60000,
      // else each packet newer than the library fills the log, ~2 million a day
      hideErrors: true,
    });
    this.bot = bot;
    bot.loadPlugin(pathfinder);
    if (pvpPlugin) { try { bot.loadPlugin(pvpPlugin); } catch (e) { log(this.name, "pvp load failed:", e.message); } }
    if (collectBlockPlugin) { try { bot.loadPlugin(collectBlockPlugin); } catch (e) { log(this.name, "collectblock load failed:", e.message); } }
    bot.once("spawn", () => this.onSpawn().catch((e) => log(this.name, "spawn setup failed:", e.message)));
    bot.on("chat", (username, message) => this.onChat(username, message));
    // Whispers (/tell, /msg, /w) reach the bot even when Bedrock chat is dropped by Geyser
    // (Bedrock 26.51 / protocol 2193 on Geyser b1243, GeyserMC/Geyser#6715). Prefix the bot name
    // so onChat treats the whisper as addressed to this bot.
    bot.on("whisper", (username, message) => this.onChat(username, `${this.name}, ${message}`));
    bot.on("kicked", (reason) => log(this.name, "kicked:", JSON.stringify(reason)));
    bot.on("error", (e) => log(this.name, "error:", e.message));
    bot.on("end", (reason) => {
      log(this.name, "disconnected:", reason, "- reconnecting in 15s");
      clearInterval(this.idleTimer);
      clearInterval(this.hostTimer);
      clearInterval(this.jumpTimer);
      clearInterval(this.rescueTimer);
      clearInterval(this.doorTimer);
      clearTimeout(this.hostStart);
      this.running = false;
      this.queue = [];
      setTimeout(() => this.connect(), 15000);
    });
  }

  async onSpawn() {
    const bot = this.bot;
    const moves = new Movements(bot);
    moves.canDig = false;
    moves.allow1by1towers = false;
    moves.allowParkour = true;
    // Plan through wooden doors and fence gates (opensByHand()): doorAssist (every 350 ms) opens a closed one in front
    // of a walking bot. The pathfinder
    // took every door for a wall, open or not, so a bed or a room behind a door upstairs had no path and the NPC
    // teleported. Its own door opening (canOpenDoors) stays off: it clicks doors that are already open shut again.
    const doorIds = new Set(Object.values(bot.registry.blocksByName)
      .filter(({ name }) => opensByHand(name)).map(({ id }) => id));
    const getBlock = moves.getBlock.bind(moves);
    moves.getBlock = (pos, dx, dy, dz) => { const b = getBlock(pos, dx, dy, dz); if (doorIds.has(b.type)) { b.safe = true; b.physical = false; } return b; };
    bot.pathfinder.setMovements(moves);

    const n = this.name, team = `ai_${n.toLowerCase()}`;
    await rcon(`gamemode creative ${n}`);
    await rcon(`team add ${team}`);
    await rcon(`team modify ${team} color ${this.cfg.color}`);
    await rcon(`team join ${team} ${n}`);
    await rcon(`item replace entity ${n} armor.head with ${this.cfg.helmet}`);
    await rcon(`item replace entity ${n} weapon.mainhand with ${this.cfg.tool}`);
    const home = state.houses[n];
    if (home) { const e = houseEntrance(home); await rcon(`tp ${n} ${e.x} ${e.y} ${e.z}`); }
    else await rcon(`tp ${n} ${this.cfg.homeCenter.x} 69 ${this.cfg.homeCenter.z}`);
    await this.settle();
    log(n, "spawned at", bot.entity.position.toString());

    this.idleTimer = setInterval(() => this.idleTick(), 30000);
    setTimeout(() => { try { this.discoverPlacesFromSigns(); } catch (e) { log(n, "sign scan failed:", e.message); } }, 20000);
    if (!home) this.enqueue({ type: "build", arg: "medieval_house", home: true, center: this.cfg.homeCenter });
    if (n === "Qwen" && !state.manorDone) {
      this.enqueue({ type: "build", arg: "grand_manor", resume: true, center: { x: -36, z: 26 } });
    }
    const pending = state.pendingTasks?.[n];
    if (pending?.length) {
      pending.forEach((t) => this.enqueue(t));
      delete state.pendingTasks[n];
      saveState();
    }

    if (this.ctx?.team) this.ctx.team.add(this);
    setTimeout(() => this.ensurePet().catch((e) => log(this.name, "pet:", e.message)), 15000);
    setTimeout(() => this.ensureHomeWorkshop().catch((e) => log(this.name, "workshop:", e.message)), 25000);
    clearInterval(this.rescueTimer);
    this.rescueTimer = setInterval(() => this.rescueTick().catch(() => {}), 3000);
    if (!this.bot._rescueHooked) { this.bot._rescueHooked = true; this.bot.on("death", () => { this.diedAt = Date.now(); log(this.name, "died"); }); }
    clearInterval(this.doorTimer);
    this.doorTimer = setInterval(() => {
      this.float();
      this.doorAssist().catch(() => {});
    }, 350);
    this.startJumpListener();
    bot.on("blockUpdate", (before, after) =>
      this.ctx?.playerBuilds?.blockUpdate(bot, before, after));
  }

  async settle() {
    await sleep(1500);
    await withTimeout(this.bot.waitForChunksToLoad(), 20000).catch(() => {});
  }

  unfinishedClaim(style) {
    return state.claims.find((c) => c.by === this.name && c.style === style && !c.done && c.site);
  }

  onChat(username, message) {
    if (!username || username === this.name || username === "Rcon" || username === "Server") return;
    if (BOT_NAMES.has(username.toLowerCase())) return;
    this.ctx?.chatlog?.add(username, message, "player");
    const lower = message.toLowerCase();
    const leading = [];
    for (const w of lower.split(/[\s,;:!?.]+/).filter(Boolean)) {
      if (BOT_NAMES.has(w)) leading.push(w);
      else if (!/^(and|&|hey|hi|ok|okay|please|yo|dear)$/.test(w)) break;
    }
    const named = leading.length ? leading.includes(this.name.toLowerCase()) : lower.includes(this.name.toLowerCase());
    const everyone = /\b(everyone|everybody|all of you|you guys|all three|all the ais?|ai friends)\b/.test(lower);
    // a library floor's librarian near the player answers what is not
    // for the NPCs (lib/librarians.js): a line naming any NPC anywhere,
    // as `named` reads it, or everyone, is for the NPCs
    const toNpcs = everyone
      || [...BOT_NAMES].some((bot) => lower.includes(bot));
    this.ctx?.librarians?.heard(username, message, toNpcs)
      .catch((error) => log("librarians", "heard failed:", error.message));
    if (!named && !everyone) return;
    if (this.cfg.paid && !named) return;
    const now = Date.now();
    if (now - this.lastChatAt < 4000) return;
    this.lastChatAt = now;
    log(this.name, `<${username}> ${message}`);
    const delay = named ? 0 : BOTS.indexOf(this.cfg) * 2500;
    setTimeout(() => this.handleRequest(username, message).catch((e) => log(this.name, "request failed:", e.message)), delay);
  }

  enqueue(task) {
    if (task.type === "stop") {
      this.queue = [];
      this.cancel = true;
      this.bot.pathfinder.setGoal(null);
      return;
    }
    this.queue.push(task);
    if (!this.running) this.runQueue();
  }

  async runQueue() {
    this.running = true;
    while (this.queue.length) {
      const task = this.queue.shift();
      this.cancel = false;
      try {
        await this.runTask(task);
        this.ctx?.lessons?.outcome(task.type, true);
      } catch (e) {
        log(this.name, `task ${task.type} failed:`, e.message);
        this.ctx?.lessons?.learn({ npc: this, type: task.type, label: task.text || task.arg || task.label || "", reason: e.message }).catch(() => {});
      }
      // set by a task that builds (lib/npc/nightrest.js)
      this.building = this.bedtime = false;
      this.busy = null;
      await sleep(500);
    }
    this.running = false;
  }

  async goTo(x, y, z, range = 2, timeoutMs = 45000) {
    try {
      await withTimeout(this.bot.pathfinder.goto(new goals.GoalNear(x, y, z, range)), timeoutMs);
    } catch {
      this.bot.pathfinder.setGoal(null);
      await rcon(`tp ${this.name} ${Math.round(x)} ${Math.round(y)} ${Math.round(z)}`);
      await sleep(500);
    }
  }

  startJumpListener() {
    this._jumpCooldown = new Map();
    this._proxCooldown = new Map();
    this._playerY = new Map();

    this.bot.on("entityMoved", (entity) => {
      if (entity.type !== "player") return;
      const username = entity.username;
      if (!username || BOT_NAMES.has(username.toLowerCase()) || HUMAN_EXCLUDE.has(username.toLowerCase())) return;
      if (this.busy?.label === "sleeping") return;

      const myPos = this.bot.entity?.position;
      if (!myPos) return;

      const d = Math.hypot(myPos.x - entity.position.x, myPos.z - entity.position.z);
      const dy = Math.abs(myPos.y - entity.position.y);
      
      // MULTIMODAL FRIENDLINESS: Look at players who get close when bot is idle
      if (d <= 5.0 && dy <= 2.0 && !this.current && (!this.bot.pathfinder || !this.bot.pathfinder.isMoving())) {
        const now = Date.now();
        const pLast = this._proxCooldown.get(username) || 0;
        if (now - pLast > 2500) {
          this._proxCooldown.set(username, now);
          this.bot.lookAt(entity.position.offset(0, 1.6, 0), true).catch(() => {});
          
          // Occasional friendly wave/sneak if they stay close
          if (Math.random() < 0.15) {
             this.bot.setControlState("sneak", true);
             setTimeout(() => this.bot.setControlState("sneak", false), 350);
          }
        }
      }

      if (d > 4.5 || dy > 2.5) {
        this._playerY.delete(username);
        return;
      }

      const prevY = this._playerY.get(username);
      this._playerY.set(username, entity.position.y);

      if (prevY !== undefined && entity.position.y - prevY > 0.28 && entity.position.y - prevY < 1.4) {
        const now = Date.now();
        const last = this._jumpCooldown.get(username) || 0;
        if (now - last > 12000) {
          this._jumpCooldown.set(username, now);
          this.interactOnJump(username, entity).catch(() => {});
        }
      }
    });
  }

  async interactOnJump(username, pEntity) {
    log(this.name, `jumping interaction with ${username}`);
    this.speakingTo = username;
    try {
      if (pEntity?.position) {
        await this.bot.lookAt(pEntity.position.offset(0, 1.6, 0), true);
      }
      this.bot.setControlState("jump", true);
      setTimeout(() => this.bot.setControlState("jump", false), 350);
      this.bot.swingArm();

      const greetings = {
        Qwen: [
          `${username}! Love the energy! *jumps with you*`,
          `${username}, up and at 'em! What's the plan today?`,
          `*hops* Haha, ${username}, you're in high spirits today!`,
        ],
        Mistral: [
          `Boing! Hey ${username}! *jumps*`,
          `${username}! Bouncing around like a rabbit in the carrot patch!`,
          `*jumps* Hey ${username}, got plenty of energy today!`,
        ],
        Glimmer: [
          `*hops* ${username}! Race you to the next lantern!`,
          `${username}! Careful, I just fixed that floor! *jumps*`,
          `*jumps* Hey ${username}! Want to build something?`,
        ],
        Gemini: [
          `${username}! Ready for action, I see! *jumps*`,
          `Haha, hey ${username}! That's the spirit!`,
          `*jumps* Good to see you, ${username}! What are we building today?`,
        ],
      };
      const list = greetings[this.name] || greetings.Qwen;
      const msg = list[Math.floor(Math.random() * list.length)];
      await this.say(msg);
    } catch (e) {
      log(this.name, "interactOnJump error:", e.message);
    } finally {
      this.speakingTo = null;
    }
  }

  async playerPos(player) {
    return core.locate(player);
  }

  async rememberPlace(name, player) {
    const clean = String(name ?? "").toLowerCase().replace(/^(this|here)\s+(as\s+)?/, "").replace(/^as\s+/, "").replace(/[^a-z0-9 '-]/g, "").trim().slice(0, 40);
    if (!clean) { await this.say("What should I call this place?"); return; }
    const pos = await this.playerPos(player);
    if (!pos) { await this.say(`I can't find where you are, ${player}.`); return; }
    this.ctx.places.places[clean] = { ...pos, desc: `${clean} (remembered by ${this.name} for ${player})`, source: "ai", at: new Date().toISOString() };
    this.ctx.places.save();
    await this.say(`Got it! "${clean}" is at ${pos.x} ${pos.y} ${pos.z}. All three of us will remember it.`);
  }

  discoverPlacesFromSigns() {
    this.ctx.places.discoverFromSigns(this.bot, this.name);
  }

  // Block placement with doorway safety & undo tracking
  // upkeep: a repair round, which a plain "undo" is never about: it
  // leaves the undo file of the last real job alone (see endJob())
  beginJob(label, upkeep = false) {
    this.job = { label, changes: [], at: new Date().toISOString(), upkeep };
  }

  async place(x, y, z, block) {
    if (!/air$/.test(block) && this.ctx?.blocksDoorway?.(x, y, z)) {
      log(this.name, `skipped ${block} at ${x} ${y} ${z} (keeps a doorway clear)`);
      return null;
    }
    const prev = this.bot.blockAt(new Vec3(x, y, z));
    if (this.job && prev) {
      const props = prev.getProperties();
      const keys = Object.keys(props);
      this.job.changes.push([x, y, z, `minecraft:${prev.name}${keys.length ? `[${keys.map((k) => `${k}=${props[k]}`).join(",")}]` : ""}`]);
    }
    return rcon(`setblock ${x} ${y} ${z} ${block}`);
  }

  endJob() {
    if (this.scaffold) this.dropScaffold().catch(() => {});
    if (!this.job || !this.job.changes.length) { this.job = null; return; }
    this.job.stopped = !!this.cancel;
    try { this.ctx?.works?.recordJob(this, this.job); } catch (e) { log(this.name, "project record failed:", e.message); }
    if (this.job.upkeep) { this.job = null; return; }
    try { fs.writeFileSync(path.join(UNDO_DIR, `undo_${this.name}.json`), JSON.stringify(this.job)); } catch {}
    this.job = null;
  }

  async attackTarget(targetEntity) {
    if (!this.bot?.pvp || !targetEntity) return false;
    await rcon(`item replace entity ${this.name} weapon.mainhand with minecraft:iron_sword`);
    this.bot.pvp.attack(targetEntity);
    return true;
  }

  stopAttack() {
    if (this.bot?.pvp) {
      try { this.bot.pvp.stop(); } catch {}
    }
  }

  async undoLast() {
    let job;
    try { job = JSON.parse(fs.readFileSync(path.join(UNDO_DIR, `undo_${this.name}.json`), "utf8")); } catch {}
    if (!job?.changes?.length) { await this.say("There's nothing of mine to undo right now."); return; }
    await this.say(`Undoing my ${job.label} (${job.changes.length} blocks)...`);
    for (let i = job.changes.length - 1; i >= 0; i--) {
      const [x, y, z, prev] = job.changes[i];
      await rcon(`setblock ${x} ${y} ${z} ${prev}`);
      if (i % 40 === 0) await sleep(20);
    }
    try { fs.unlinkSync(path.join(UNDO_DIR, `undo_${this.name}.json`)); } catch {}
    const p = this.ctx.places.places;
    for (const [k, v] of Object.entries(p)) if (v.source === "ai" && v.desc?.startsWith(job.label)) delete p[k];
    this.ctx.places.save();
    state.claims = state.claims.filter((c) => !(c.by === this.name && c.undoLabel === job.label));
    saveState();
    await this.say(`Done, the ${job.label} is gone and everything is back the way it was.`);
  }
}

// Fallback executor for tasks handled by base construction / movement
async function baseRunTask(t) {
  switch (t.type) {
    case "build": {
      if (t.arg === "titanic_ship" || /titanic|ocean liner/i.test(t.text ?? "")) {
        this.busy = { label: "building a Titanic-style ship" };
        return this.buildShip(t, /\b(big|large|huge|bigger)\b/i.test(t.message ?? "") ? 61 : 41);
      }
      const style = buildStyle(t.arg, t.text);
      if (!style) {
        this.busy = { label: `designing and building ${t.text}` };
        return this.designBuild(t.text, t.player, t.here);
      }
      this.busy = { label: `building a ${style.replace(/_/g, " ")}` };
      return this.build(style, t);
    }
    case "design":
      this.busy = { label: `designing and building ${t.text}` };
      return this.designBuild(t.text, t.player, t.here);
    case "plant":
      this.busy = { label: `planting ${t.arg || "trees"} for ${t.player}` };
      return this.plant(t.player, t.arg);
    case "lights":
      this.busy = { label: `lighting up the area around ${t.player}` };
      return this.lightUp(t.player);
    case "mural":
      this.busy = { label: `putting up a mural for ${t.player}` };
      return this.mural(t.player);
    case "decorate":
      this.busy = { label: "decorating house doors around the city" };
      return this.decorate();
    case "holiday":
      this.busy = { label: "changing the holiday decorations" };
      return this.ctx.holidays.round(this);
    case "remember":
      return this.rememberPlace(t.text, t.player);
    case "learn":
      this.busy = { label: `studying ${t.text}` };
      return this.learnSkill(t.text);
    case "home":
      this.busy = { label: "heading home" };
      return this.goHome();
    case "guide":
      this.busy = { label: `showing ${t.player} the way to your house` };
      return this.guide(t.player);
    case "sleep":
      this.busy = { label: "sleeping" };
      return this.sleepAtHome();
    case "wander":
      return this.wander();
    default:
      log(this.name, `unknown task type: ${t.type}`);
      return null;
  }
}

// Mix in construction methods & npc subsystem methods onto AiBot
Object.assign(AiBot.prototype, constructionMethods);
const npcLib = require("./lib/npc");
const { opensByHand } = require("./lib/npc/movement");
const { FURNITURE } = require("./lib/npc/furniture");
Object.assign(AiBot.prototype, npcLib.methods);

// ---------- team brain setup ----------
const { Team } = require("./lib/team");
const { Routes } = require("./lib/routes");
const { Villagers } = require("./lib/villagers");
const { Inventory } = require("./lib/inventory");
const { Games } = require("./lib/games");
const { Labels } = require("./lib/labels");
const { Scheduler } = require("./lib/scheduler");
const { ChatLog } = require("./lib/chatlog");
const { RoutineLog } = require("./lib/routinelog");
const { Animals } = require("./lib/animals");
const { Beds } = require("./lib/beds");
const { Carts } = require("./lib/carts");
const { Pets } = require("./lib/pets");
const { Mounts } = require("./lib/mounts");
const { PathFix } = require("./lib/pathfix");
const { Golems } = require("./lib/golems");
const { Welcome } = require("./lib/welcome");
const { CityWorks } = require("./lib/cityworks");
const { Tools } = require("./lib/tools");
const { Ops } = require("./lib/ops");
const { News } = require("./lib/news");
const { Todo } = require("./lib/todo");
const { Agenda } = require("./lib/agenda");

const behaviors = JSON.parse(fs.readFileSync(path.join(__dirname, "config", "behaviors.json"), "utf8"));
let areasData = readJSON(path.join(__dirname, "config", "areas.json"), {});
fs.watchFile(path.join(__dirname, "config", "areas.json"), { interval: 5000 }, () => { areasData = readJSON(path.join(__dirname, "config", "areas.json"), areasData); });
fs.watchFile(path.join(__dirname, "config", "behaviors.json"), { interval: 5000 }, () => {
  try { Object.assign(behaviors, JSON.parse(fs.readFileSync(path.join(__dirname, "config", "behaviors.json"), "utf8"))); log("main", "behaviors.json reloaded"); } catch {}
});

const team = new Team(behaviors);
const routes = new Routes(team);
const inBox = (list, x, z) => (list ?? []).some((r) => r.x1 !== undefined && x >= r.x1 && x <= r.x2 && z >= r.z1 && z <= r.z2);
const inventory = new Inventory();
const { floorsOf } = require("./lib/libraryfloors");
const villagersReg = new Villagers(() => placesMgr.all(), inventory,
  () => floorsOf(behaviors.libraryFloors, areasData));
const games = new Games(team);
const labels = new Labels();
const chatlog = new ChatLog();
const routineLog = new RoutineLog();
const todo = new Todo();
const tools = new Tools(Object.values(SECRETS).filter((v) => typeof v === "string"));

const cityBoxes = () => {
  const o = behaviors.walls.outer;
  const xs = o.map((p) => p.x ?? p[0]), zs = o.map((p) => p.z ?? p[1]);
  return [
    { x1: Math.min(...xs) - 2, z1: Math.min(...zs) - 2, x2: Math.max(...xs) + 2, z2: Math.max(...zs) + 2 },
    ...(behaviors.cityOutsideWalls ?? []).filter((r) => r.x1 !== undefined),
  ];
};
const animals = new Animals(() => placesMgr.all(), cityBoxes);
const beds = new Beds();

const doorsFile = () => readJSON(path.join(__dirname, "doors.json"), { doors: [] }).doors;
let doorCells = null, doorCellsAt = 0;
function blocksDoorway(x, y, z) {
  if (!doorCells || Date.now() - doorCellsAt > 60000) {
    doorCells = new Set();
    doorCellsAt = Date.now();
    const DIRS = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
    for (const d of doorsFile()) {
      const [dx, dz] = DIRS[d.facing] ?? [0, 0];
      for (const s of [-2, -1, 0, 1, 2]) for (const dy of [0, 1, 2]) doorCells.add(`${d.x + dx * s},${d.y + dy},${d.z + dz * s}`);
    }
    for (const l of behaviors.extraLabels ?? []) for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const dy of [-1, 0, 1]) doorCells.add(`${l.x + a},${l.y + dy - 1},${l.z + b}`);
  }
  return doorCells.has(`${x},${y},${z}`);
}

const ACTIONS = [
  "ACTION: come - walk to the player along the paths and stand in front of them facing them (teleport only if very far)",
  "ACTION: tp - teleport to the player right away",
  "ACTION: admin <what the player asked, e.g. op TardyBridge28 / gamemode creative TardyBridge28 / set my spawn point here / tp TardyBridge28 to me / make it day / clear weather / difficulty easy> - run a server command, ONLY when a human explicitly asks for it",
  "ACTION: follow <me | NPC name | player name> - walk behind them until told to stop",
  "ACTION: goto <place or area, e.g. science tower floor 12, aiden house floor 2> - go there yourself",
  "ACTION: lead <place or area> - take the player there, walking together",
  "ACTION: remember <place name> - save where the player stands as a new place",
  "ACTION: emote <jump | wave | dance | spin | bow | hi | funny> - body language in front of the player",
  "ACTION: look [player or NPC name] - describe what they are seeing right now and give an honest opinion",
  "ACTION: improve [lamps | lights | flowers | paintings] - make the area around the player nicer",
  "ACTION: ask <NPC name> <request> - pass a request to a teammate",
  "ACTION: askmayor <the problem> - when you are blocked and cannot solve "
    + "it, ask the mayor how to do it",
  "ACTION: split <job> - divide a big job fairly between the team",
  "ACTION: play <soccer | tag | cart chase | slide | swim> - soccer/tag at the stadium, a minecart chase on the wall railway (NPCs against each other if the player wants to watch), ride a water slide or swim in the pool at Graywolf Lodge",
  "ACTION: lessons - tell what the team has learned from past mistakes and the track record",
  "ACTION: relax [hot tub | stands | deck chair | fireplace | promenade] - take a break: soak in the lodge hot tub, sit in the stadium stands, lounge on a deck chair, warm up by the fireplace or stroll the Titanic promenade",
  "ACTION: relax <boat | sea boat | lake boat | horse> - a round trip in "
    + "one of the town's boats or on its horse, back to its place",
  "ACTION: relax cats - befriend one of the town's cats with fish, or "
    + "visit your cat friend",
  "ACTION: nation - the state of the nation: citizens, beds, landmarks, skills, work done and the national goals",
  "ACTION: event fireworks - a fireworks show over the City Stadium (event titanic / mansion / market day for the other galas)",
  "ACTION: craft <item with optional enchantments and name> - make it at the workshop from storehouse materials; bring it if the player asked you to bring it, otherwise store it",
  `ACTION: furnish <${Object.keys(FURNITURE).join(" | ")
    .replace(/_/g, " ")}> - `
    + "put one from the storehouse, or a newly made one, into your own house",
  "ACTION: wardrobe - set up the armor stand in your house, with your armor "
    + "and sword, and put your tools into your chest",
  "ACTION: outfit <armor | everyday> - go home and change your clothes",
  "ACTION: give <item> <count> - bring the player items from the storehouse",
  "ACTION: bake - bake bread from storehouse wheat",
  "ACTION: mine [blocks, default 32] - a mining run in the Wolf Ridge mine (deepslate level, outside the city): dig the tunnel on, collect the ore (coal, iron, copper, gold, redstone, lapis, diamonds) and store it in the City Storehouse",
  "ACTION: gate <open | shut> <north | east | west> - work a redstone gate "
    + "of the city wall: a stone button on either side of the wall, under "
    + "its sign, opens it, and the same button shuts it",
  "ACTION: lightningrods - check the lightning rods over the town and put up missing ones, so storms cannot turn villagers into witches",
  "ACTION: fish [minutes] - fish with a rod from the harbour's jetty, for "
    + "the storehouse",
  "ACTION: meal <breakfast | lunch | dinner> - eat what you carry or have at "
    + "home, or else from the storehouse",
  "ACTION: shopping - bring a week of ingredients home from the storehouse",
  "ACTION: cook - cook your next three meals at home",
  "ACTION: garden | animals | tame | farm | villagers | storehouse - town chores (tame = tame a wild horse and bring it to the stable)",
  "ACTION: penpatrol - check every animal pen in town (including buildings' own pens like the restaurant's cows and chickens) and round up any strays; use this if a player says animals escaped",
  "ACTION: harvest <carrots | potatoes | wheat | beetroots | crops> - pick the ripe ones, replant, store the harvest",
  "ACTION: feed <chickens | cows | sheep | pigs | horses | animals> - feed the animals in the pens",
  "ACTION: collect <wool | milk | eggs | honey> - gather it into the storehouse",
  "ACTION: rename <old name> to <new name> - rename a structure or a room/area for the whole team (and its door labels)",
  "ACTION: labels - check every door label in town and rebuild missing ones",
  "ACTION: structures [list | about <name> | found <what it is> | discover] - the structure atlas: villages, outposts, dungeons, temples outside the city, what we would get there and whether it is worth a rail line; found = record a new one where the player stands; to go there use ACTION: lead <name>",
  "ACTION: learn <topic> - research it on the web and remember it as a skill",
  "ACTION: design <description> - design and build something with no ready-made style",
  "ACTION: build <style> - medieval_house, grand_manor, small_cabin, stone_cottage, modern_house, four_floor_house, titanic_ship, or an imported village building by name (e.g. plains_small_house_1, taiga_medium_house_2, snowy_library_1, desert_temple_1, plains_animal_pen_1; say ACTION: schematic list to see them all)",
  "ACTION: schematic <list [word] | find [what, default village house] | import [url] | check <name>> - ready-made structures: list the imported blueprints, browse Planet Minecraft / minecraft-schematics for new ones (a person downloads the file into the bots' schematics/inbox), import the inbox or a direct link, or check a blueprint's floors and stairs. Never write blueprint names or lists yourself - the action prints the real ones",
  "ACTION: mapinside <building> [radius] - walk to the building and map its inside: floors, stairs/ladders between them, and problems like blocked stairs or floors nobody can reach; saved so every NPC can find its way inside",
  "ACTION: plant <trees | flowers>, ACTION: lights, ACTION: mural, ACTION: decorate - decorating",
  "ACTION: undo [what, e.g. the path to the stadium / the reroute of Pall Mall / the cottage] - take back a project (yours by default) with its blocks, labels, paths and signposts",
  "ACTION: path <from X to Y | to X | in front of me> - lay a new 3-wide dirt path, register it in the routes, give it a street name and update signposts",
  "ACTION: reroute <street name | this street> [via here | via <place>] - take up a street and lay it a new way (asks first)",
  "ACTION: move <building> to <place | here> - move a building we built, with its doors, labels and path (asks first)",
  "ACTION: signposts - refresh street names, street signs and the direction signposts at intersections",
  "ACTION: todo <add X | list | work on | X done | cancel X | approve X> "
    + "- the shared to-do list (approve #N starts a queued project of the "
    + "mayor at once)",
  "ACTION: news [write | give] - Villager News: tell the latest Wolf Ridge Gazette headlines and give the player a copy (write = publish a fresh issue)",
  "ACTION: recoverbed - reclaim your house bed from squatting villagers and ensure it is reserved for you",
  "ACTION: recoverbees - repopulate the storehouse apiary beehives with active bees so honey is produced",
  "ACTION: home | guide | stop",
];

// Construct TownContext
const townContext = new TownContext({
  team,
  routes,
  villagers: villagersReg,
  inventory,
  games,
  behaviors,
  agenda: new Agenda(behaviors),
  areas: () => areasData,
  labels,
  places: placesMgr,
  savePlaces: () => placesMgr.save(),
  saveAreas: () => writeJSON(path.join(__dirname, "config", "areas.json"), areasData),
  saveBehaviors: () => writeJSON(path.join(__dirname, "config", "behaviors.json"), behaviors),
  allPlaces: () => placesMgr.all(),
  // city places first; then the structure atlas, so "goto/lead Mossbrook" walks to a structure outside the city
  findPlace: (q) => placesMgr.find(q) ?? (() => { const st = townContext.structures?.find(q); return st ? [st.name.toLowerCase(), { x: st.x, y: st.y ?? 70, z: st.z, desc: st.id, kind: "structure" }] : null; })(),
  state,
  houseEntrance,
  saveState,
  skillsSummary,
  firecrawlSearch: core.firecrawlSearch,
  baseRunTask,
  ACTIONS,
  saveRoutes: () => writeJSON(path.join(__dirname, "routes.json"), routes.cache),
  insideCity: (x, z) => team.insideOuter(x, z) || inBox(behaviors.cityOutsideWalls, x, z),
  freeRoam: (x, z) => inBox(behaviors.freeRoam, x, z),
  friendOf: (name) => { const f = behaviors.friendships.find((r) => r.a === name || r.b === name); return f ? (f.a === name ? f.b : f.a) : null; },
  dayTime: async () => { const r = await rcon("time query day"); const n = Number((r ?? "").match(/(\d+) tick/)?.[1]); return Number.isFinite(n) ? n % 24000 : null; },
  blocksDoorway,
  chatlog, routineLog,
  animals,
  beds,
  cityBoxes,
  todo,
  tools,
});

const { Reflections } = require("./lib/reflections");
const reflections = new Reflections();
townContext.register("reflections", reflections);
const { BuildResearch } = require("./lib/buildresearch");
const { MapView } = require("./lib/mapview");
townContext.register("buildResearch", new BuildResearch());
townContext.register("mapView", new MapView());
const { PlayerBuilds } = require("./lib/playerbuilds");
const playerBuilds = townContext.register("playerBuilds", new PlayerBuilds({
  team, placeOf: (position) => villagersReg.nearestPlace(position),
  exclude: HUMAN_EXCLUDE }));
setInterval(() => playerBuilds.flush(), 60000);

const { LandOffice } = require("./lib/landoffice");
const land = townContext.register("land", new LandOffice(townContext));
routes.districts = () => land.districts();

const { Milestones } = require("./lib/milestones");
const milestones = new Milestones();
townContext.register("milestones", milestones);

townContext.register("skills", skills);
const { Lessons } = require("./lib/lessons");
const lessons = new Lessons(townContext);
townContext.register("lessons", lessons);
const { Nation } = require("./lib/nation");
townContext.register("nation", new Nation(townContext));
team.onFailure = (e) => lessons.learn({ npc: team.get?.(e.by), type: e.type, label: e.label, reason: e.status }).catch(() => {});
townContext.register("carts", new Carts(townContext));
townContext.register("pets", new Pets(townContext));
townContext.register("mounts", new Mounts(townContext));
townContext.register("pathFix", new PathFix());
townContext.register("golems", new Golems(townContext));
townContext.register("welcome", new Welcome(townContext));
const { Stock } = require("./lib/stock");
townContext.register("stock", new Stock(townContext));
const { Ideas } = require("./lib/ideas");
townContext.register("ideas", new Ideas(townContext));
const { MayorHelp } = require("./lib/mayorhelp");
townContext.register("mayorHelp", new MayorHelp(townContext));
const { TownAudit } = require("./lib/townaudit");
townContext.register("townAudit", new TownAudit(townContext));
const { KnowledgeRoom } = require("./lib/knowledgeroom");
townContext.register("knowledge", new KnowledgeRoom());
townContext.register("works", new CityWorks(townContext));
townContext.register("ops", new Ops(townContext, Object.values(SECRETS).filter((v) => typeof v === "string")));
townContext.register("news", new News(townContext));
const { NightWatch } = require("./lib/nightwatch");
townContext.register("nightWatch", new NightWatch(rcon));
const { Holidays } = require("./lib/holidays");
townContext.register("holidays", new Holidays(townContext));
const { Librarians } = require("./lib/librarians");
townContext.register("librarians", new Librarians(townContext));
const { Chests } = require("./lib/chests");
townContext.register("chests", new Chests(townContext));
const { Structures } = require("./lib/structures");
townContext.register("structures", new Structures(() => placesMgr.all()));
const { AmbientEngine } = require("./lib/ambient");
const ambient = new AmbientEngine(team);
townContext.register("ambient", ambient);
const { TownEvents } = require("./lib/events");
const events = new TownEvents(townContext);
townContext.register("events", events);

// Initialize legacy npcLib hook with context
npcLib.init(townContext);

log("main", `starting ${BOTS.length} AI players via ${PROXY_HOST}:${PROXY_PORT} as MC ${CLIENT_VERSION}`);
const aiBots = [];
BOTS.forEach((cfg, i) => setTimeout(() => { const ai = new AiBot(cfg, townContext); aiBots.push(ai); team.add(ai); }, i * 8000));
setTimeout(() => new Scheduler({
  team, routes, inventory, behaviors, labels, villagers: villagersReg,
  animals, beds, carts: townContext.carts, games, todo, works: townContext.works, news: townContext.news,
  dayTime: townContext.dayTime, ambient, structures: townContext.structures, state,
  knowledge: townContext.knowledge,
  pathFix: townContext.pathFix,
  golems: townContext.golems,
  townAudit: townContext.townAudit,
  welcome: townContext.welcome,
  librarians: townContext.librarians,
  nightWatch: townContext.nightWatch,
  holidays: townContext.holidays,
  mounts: townContext.mounts,
  findPlace: townContext.findPlace,
}).start(), BOTS.length * 8000 + 20000);

// Human operators hook
const joinSeen = new Set();
setInterval(async () => {
  const online = aiBots.filter((b) => b.bot?.entity);
  if (!online.length) return;
  const humans = Object.keys(online[0].bot.players).filter((p) => !BOT_NAMES.has(p.toLowerCase()) && !HUMAN_EXCLUDE.has(p.toLowerCase()) && p.toLowerCase() !== "tester");
  for (const h of [...joinSeen]) if (!humans.includes(h)) joinSeen.delete(h);
  for (const h of humans) {
    if (joinSeen.has(h)) continue;
    joinSeen.add(h);
    const commands = joinCommands(behaviors, h);
    for (const command of commands) await rcon(command);
    log("join", `${h}: ${commands.join(", ") || "guest"}`);
  }
}, 4000);

// Logins with an operator's name, or as the Minecraft MCP's player, which is
// an operator too (level 2 in ops.json): see lib/loginguard.js.
const SERVER_LOG = "/mclogs/latest.log";
const loginGuard = new LoginGuard({ behaviors, log,
  viaProxy: () => dns.promises.lookup("viaproxy")
    .then(({ address }) => address, () => null),
  kick: async (name, why) => {
    await rcon(`kick ${name} This name is reserved`);
    log("guard", `kicked ${name}: ${why}`);
  } });
let serverLogOffset = null;
setInterval(async () => {
  let size;
  try { size = fs.statSync(SERVER_LOG).size; } catch { return; }
  if (serverLogOffset === null || size < serverLogOffset) serverLogOffset = serverLogOffset === null ? size : 0;
  if (size === serverLogOffset) return;
  const fd = fs.openSync(SERVER_LOG, "r");
  const buf = Buffer.alloc(size - serverLogOffset);
  fs.readSync(fd, buf, 0, buf.length, serverLogOffset);
  fs.closeSync(fd);
  serverLogOffset = size;
  await loginGuard.read(buf.toString("utf8"));
}, 500);

// Guardian loop
const guardCooldown = new Map();
setInterval(async () => {
  const online = aiBots.filter((b) => b.bot?.entity);
  if (!online.length) return;
  const humans = Object.keys(online[0].bot.players).filter((p) => !BOT_NAMES.has(p.toLowerCase()) && !HUMAN_EXCLUDE.has(p.toLowerCase()));
  for (const player of humans) {
    if (Date.now() - (guardCooldown.get(player) ?? 0) < 8000) continue;
    const found = [];
    for (const g of HOSTILE_GROUPS) {
      const r = await rcon(`execute at ${player} if entity @e[type=${g},distance=..14]`);
      if (r && /passed/i.test(r)) found.push(g);
    }
    if (!found.length) continue;
    log("guard", `${player}: ${found.join(", ")}`);
    guardCooldown.set(player, Date.now());
    const busyBuilding = (b) => /build|design|planting|undo/.test(b.busy?.label ?? "");
    const hero = online.find((b) => !busyBuilding(b) && b.busy?.label !== "sleeping") ?? online.find((b) => !busyBuilding(b)) ?? online[0];
    if (!busyBuilding(hero)) {
      await rcon(`execute at ${player} run tp ${hero.name} ~1.5 ~ ~1.5`);
      await rcon(`item replace entity ${hero.name} weapon.mainhand with minecraft:iron_sword`);
      const hostile = hero.bot.nearestEntity ? hero.bot.nearestEntity((e) => e.type === "mob" && (e.name?.includes("zombie") || e.name?.includes("skeleton") || e.name?.includes("spider") || e.name?.includes("creeper"))) : null;
      if (hostile && hero.bot?.pvp) {
        hero.attackTarget(hostile);
      } else {
        for (let i = 0; i < 3; i++) {
          hero.bot.swingArm();
          await rcon(`execute at ${player} as @e[type=${found[0]},distance=..14,sort=nearest,limit=1] at @s run particle minecraft:sweep_attack ~ ~1 ~ 0.3 0.3 0.3 0 1`);
          await sleep(250);
        }
      }
      setTimeout(() => {
        hero.stopAttack();
        rcon(`item replace entity ${hero.name} weapon.mainhand with minecraft:air`).catch(() => {});
      }, 4000);
    }
    for (const g of found) {
      const out = (await rcon(`execute at ${player} run kill @e[type=${g},distance=..14]`)) ?? "(no reply)";
      log("guard", "kill", g, out);
      // a witch with a name was one of our villagers, struck by lightning: tell the mayor (it reads recent work)
      const who = g === "minecraft:witch" && out.match(/Killed (?!Witch\b)([A-Z][\w ]+)/)?.[1];
      if (who) {
        team.addWork({ by: "guard", type: "witch", label: `villager ${who} had been turned into a witch by lightning (killed near ${player}) - check the lightning rods`, status: "done" });
        villagersReg.respawn(who, "turned into a witch by lightning").then((r) => { if (r) rcon(`tellraw @a {"text":"${who} the ${r.profession} is back at work - the witch is gone.","color":"green"}`).catch(() => {}); }).catch((e) => log("villagers", "respawn failed:", e.message));
      }
    }
    await rcon(`execute at ${player} run playsound minecraft:entity.player.attack.sweep player @a ~ ~ ~ 1 1`);
    if (Date.now() - (hero.lastGuardSay ?? 0) > 60000) {
      hero.lastGuardSay = Date.now();
      const what = found.map((g) => g.replace(/^#?minecraft:/, "").replace("undead", "undead monster").replace(/_/g, " ")).join(" and ");
      hero.say(`Watch out, ${player}! I took care of the ${what} near you.`,
        { routine: false }).catch(() => {});
    }
  }
}, 6000);

module.exports = {
  AiBot,
  baseRunTask,
  townContext,
};
