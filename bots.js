const fs = require("fs");
const path = require("path");
const net = require("net");
const mineflayer = require("mineflayer");
const { pathfinder, Movements, goals } = require("mineflayer-pathfinder");
const { Vec3 } = require("vec3");
const { RCON_PASSWORD, LITELLM_KEY } = require("/secrets/secrets.js");
const { shipOffsets } = require("./ship.js");

process.on("unhandledRejection", (e) => log("main", "unhandledRejection:", e?.message ?? e));
process.on("uncaughtException", (e) => log("main", "uncaughtException:", e?.message ?? e));

const PROXY_HOST = process.env.PROXY_HOST || "viaproxy";
const PROXY_PORT = Number(process.env.PROXY_PORT || 25568);
const CLIENT_VERSION = process.env.CLIENT_VERSION || "26.1";
const RCON_HOST = "minecraft-java";
const RCON_PORT = 25575;
const BLUEPRINT_DIR = "/blueprints";
const STATE_PATH = path.join(__dirname, "state.json");
const BUILD_DELAY_MS = 55;

const LITELLM_URL = "http://litellm-claude-proxy:4000/v1/chat/completions";
const FIRECRAWL_URL = "http://firecrawl-api:3002/v2/search";

// Walled city interior: walls at x=-71/45 and z=-9/61 (east district added 2026-09-13), grass surface at y=68.
const CITY = { minX: -69, maxX: 43, minZ: -7, maxZ: 59, groundY: 68 };
const FOOD_CHEST = { x: -70, y: 69, z: 5 };

// The roster lives in config/npcs.json (add a new NPC there); shared behaviours in config/behaviors.json.
const SECRETS = require("/secrets/secrets.js");
const BOTS = JSON.parse(fs.readFileSync(path.join(__dirname, "config", "npcs.json"), "utf8")).npcs.map((n) => ({
  ...n,
  pitch: n.voicePitch ?? 1,
  llm: { url: n.llm.url, model: n.llm.model, extraBody: n.llm.extraBody, headers: n.llm.authSecret ? { Authorization: `Bearer ${SECRETS[n.llm.authSecret]}` } : {} },
}));
const BOT_NAMES = new Set(BOTS.map((b) => b.name.toLowerCase()));
const STYLES = ["medieval_house", "grand_manor", "small_cabin", "stone_cottage", "modern_house", "four_floor_house"];
const CROPS = { wheat: 7, carrots: 7, potatoes: 7, beetroots: 3 };
const HUMAN_EXCLUDE = new Set(["surveyor"]);
const HOSTILE_GROUPS = ["#minecraft:undead", "minecraft:creeper", "minecraft:spider", "minecraft:cave_spider", "minecraft:witch",
  "minecraft:slime", "#minecraft:illager", "minecraft:vex", "minecraft:ravager", "minecraft:silverfish", "minecraft:breeze", "minecraft:bogged"];
const BANNED_ITEMS = /^(command_block|chain_command_block|repeating_command_block|command_block_minecart|structure_block|structure_void|jigsaw|barrier|debug_stick|bedrock|end_portal_frame|spawner|trial_spawner|light|knowledge_book|tnt|tnt_minecart|end_crystal|respawn_anchor)$|_spawn_egg$/;
const UNDO_DIR = __dirname;
const SITE_CLEAR = (name) => PASSABLE.has(name) || /^(light|large_fern|dead_bush|snow|seagrass|.*(flower|tulip|daisy|orchid|allium|bluet|poppy|dandelion|cornflower|lily_of_the_valley|rose_bush|lilac|peony|sunflower|torchflower|pitcher_plant|wildflowers|leaf_litter|bush))$/.test(name);
// Inside the walls: the old city, the ocean district and the mansion grounds.
const WALLED = [{ x1: -70, x2: 44, z1: -8, z2: 60 }, { x1: -70, x2: 44, z1: 62, z2: 192 }, { x1: -151, x2: -72, z1: 98, z2: 192 }];
const insideWalls = (x, z) => WALLED.some((r) => x >= r.x1 && x <= r.x2 && z >= r.z1 && z <= r.z2);
const OPEN_GROUND = new Set(["grass_block", "dirt", "coarse_dirt", "podzol", "sand", "red_sand", "gravel", "stone", "snow_block", "polished_andesite", "moss_block"]);
const PASSABLE = new Set(["air", "cave_air", "short_grass", "tall_grass", "fern", "dandelion", "poppy"]);

function log(who, ...args) {
  console.log(new Date().toISOString().slice(11, 19), `[${who}]`, ...args);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
}

// ---------- persistent state (houses, claimed build sites) ----------
let state = { houses: {}, claims: [] };
try {
  state = { ...state, ...JSON.parse(fs.readFileSync(STATE_PATH, "utf8")) };
} catch {}
function saveState() {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}
state.skills ??= {};

// ---------- shared city map: named places (hand-maintained + remembered by the AIs + discovered from signs) ----------
const PLACES_PATH = path.join(__dirname, "places.json");
let places = {};
function loadPlaces() {
  try { places = JSON.parse(fs.readFileSync(PLACES_PATH, "utf8")); } catch {}
}
function savePlaces() {
  fs.writeFileSync(PLACES_PATH, JSON.stringify(places, null, 2));
}
loadPlaces();
fs.watchFile(PLACES_PATH, { interval: 5000 }, loadPlaces);

function allPlaces() {
  const out = { ...places };
  for (const [n, h] of Object.entries(state.houses)) {
    const e = houseEntrance(h);
    out[`${n.toLowerCase()} house`] = { x: e.x, y: e.y, z: e.z, desc: `${n}'s medieval house` };
  }
  if (state.playerHome) {
    const a = state.playerHome.approach ?? state.playerHome;
    out["player house"] = { x: a.x, y: a.y ?? 69, z: a.z, desc: "the players' home, the converted pillager watchtower" };
  }
  return out;
}
const STOP_WORDS = new Set(["the", "to", "my", "your", "our", "a", "an", "of", "at", "in", "me", "take", "go", "please", "show", "way", "where", "is"]);
function findPlace(query) {
  const all = allPlaces();
  const q = String(query ?? "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  if (!q) return null;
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
function placesSummary(limit = 45) {
  const entries = Object.entries(allPlaces()).sort((a, b) => (a[1].source === "sign") - (b[1].source === "sign"));
  return entries.slice(0, limit).map(([k, v]) => `${k} (${v.x} ${v.y} ${v.z})`).join("; ");
}

// ---------- skills: notes the AIs learned from the web (shared by all three) ----------
const BUILTIN_SKILLS = {
  "titanic ship": "RMS Titanic (1912): 269 m liner, black hull with a red underside below the waterline, white band and white superstructure decks, four buff funnels with black tops (the 4th was a dummy), two tall masts with a wireless aerial between them, lifeboats along the top deck. You can build a scaled model on water with ACTION: build titanic_ship (add 'big' for a 61-block version).",
  "freeform design": "For anything without a ready-made style use ACTION: design <description>: you plan it as solid volumes of real vanilla blocks, then build it block by block near the player.",
};
// the shared skill library (skills/ folder) - created lazily once state.json is loaded
let skillLib = null;
const skills = () => (skillLib ??= new (require("./lib/skills").Skills)(BUILTIN_SKILLS, state.skills ?? {}));
function skillsSummary() { return skills().summary(25); }
function relevantSkills(text) { return skills().relevant(text); }

// ---------- minimal Source RCON client ----------
class Rcon {
  constructor() {
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = Buffer.alloc(0);
    this.connected = false;
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.socket = net.createConnection(RCON_PORT, RCON_HOST, () => {
        this._send(3, RCON_PASSWORD).then(() => { this.connected = true; resolve(); }).catch(reject);
      });
      this.socket.on("data", (d) => this._onData(d));
      this.socket.on("error", (e) => { this.connected = false; reject(e); });
      this.socket.on("close", () => { this.connected = false; });
    });
  }
  _onData(data) {
    this.buffer = Buffer.concat([this.buffer, data]);
    while (this.buffer.length >= 4) {
      const len = this.buffer.readInt32LE(0);
      if (this.buffer.length < 4 + len) break;
      const packet = this.buffer.subarray(0, 4 + len);
      this.buffer = this.buffer.subarray(4 + len);
      const id = packet.readInt32LE(4);
      const body = packet.subarray(12, packet.length - 2).toString("utf8");
      const cb = this.pending.get(id) ?? (id === -1 ? [...this.pending.values()][0] : null);
      if (cb) cb(body, id);
    }
  }
  _send(type, payload) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const payloadBuf = Buffer.from(payload + "\0\0", "utf8");
      const packet = Buffer.alloc(12 + payloadBuf.length);
      packet.writeInt32LE(8 + payloadBuf.length, 0);
      packet.writeInt32LE(id, 4);
      packet.writeInt32LE(type, 8);
      payloadBuf.copy(packet, 12);
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("rcon timeout")); }, 8000);
      this.pending.set(id, (body, respId) => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (type === 3 && respId === -1) reject(new Error("rcon auth failed"));
        else resolve(body);
      });
      this.socket.write(packet);
    });
  }
}
let rconClient = null;
const rcon = (cmd) => require("./lib/core").rcon(cmd);
async function rconLegacy(cmd) {
  try {
    if (!rconClient || !rconClient.connected) {
      rconClient = new Rcon();
      await rconClient.connect();
    }
    return await rconClient._send(2, cmd);
  } catch (e) {
    log("rcon", `"${cmd.slice(0, 60)}" failed:`, e.message);
    rconClient = null;
    return null;
  }
}

// ---------- LLM + Firecrawl ----------
async function chatLLM(llm, system, user, opts = {}) {
  const res = await fetch(llm.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...llm.headers },
    body: JSON.stringify({
      model: llm.model,
      messages: [{ role: "system", content: system }, ...(opts.history ?? []), { role: "user", content: user }],
      max_tokens: opts.maxTokens ?? 800,
    }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 90000),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
  const data = await res.json();
  return (data.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

// Search + read the top pages, for learning a skill.
async function firecrawlResearch(query) {
  const res = await fetch(FIRECRAWL_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, limit: 3, scrapeOptions: { formats: ["markdown"], onlyMainContent: true } }),
    signal: AbortSignal.timeout(120000),
  });
  const data = await res.json();
  const results = data?.data?.web ?? [];
  return results.map((r, i) => {
    const md = (r.markdown ?? "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ");
    return `${i + 1}. ${r.title ?? ""} (${r.url ?? ""})\n${(md || r.description || "").slice(0, 2500)}`;
  }).join("\n\n") || "No search results found.";
}

async function firecrawlSearch(query) {
  const res = await fetch(FIRECRAWL_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, limit: 3 }),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json();
  const results = data?.data?.web ?? [];
  if (!results.length) return "No search results found.";
  return results.map((r, i) => `${i + 1}. ${r.title ?? ""} - ${r.description ?? r.url ?? ""}`).join("\n");
}

// ---------- blueprints: expand the datapack .mcfunction files into block lists ----------
function loadBlueprint(name) {
  const text = fs.readFileSync(path.join(BLUEPRINT_DIR, "houses", `${name}.mcfunction`), "utf8");
  const blocks = new Map();
  const extras = [];
  const fillRe = /^fill ~(-?\d+) ~(-?\d+) ~(-?\d+) ~(-?\d+) ~(-?\d+) ~(-?\d+) (\S+)/;
  const setRe = /^setblock ~(-?\d+) ~(-?\d+) ~(-?\d+) (\S+)/;
  const itemRe = /^item replace block ~(-?\d+) ~(-?\d+) ~(-?\d+) (.+)$/;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    let m;
    if ((m = line.match(fillRe))) {
      const [x1, y1, z1, x2, y2, z2] = m.slice(1, 7).map(Number);
      for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++)
        for (let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++)
          for (let z = Math.min(z1, z2); z <= Math.max(z1, z2); z++) blocks.set(`${x},${y},${z}`, m[7]);
    } else if ((m = line.match(setRe))) {
      blocks.set(`${m[1]},${m[2]},${m[3]}`, m[4]);
    } else if ((m = line.match(itemRe))) {
      extras.push({ x: +m[1], y: +m[2], z: +m[3], rest: m[4] });
    }
  }
  const list = [];
  for (const [k, block] of blocks) {
    if (block === "minecraft:air") continue;
    const [x, y, z] = k.split(",").map(Number);
    list.push({ x, y, z, block });
  }
  // Solid structure first, attachables (ladders, lanterns, beds, torches, panes) after their supports exist.
  const late = (b) => /ladder|lantern|torch|bed|pane|door|chest|table|furnace|barrel|carpet|flower_pot/.test(b.block);
  list.sort((a, b) => late(a) - late(b) || a.y - b.y || a.x - b.x || a.z - b.z);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, maxY = 0;
  for (const b of list) {
    minX = Math.min(minX, b.x); maxX = Math.max(maxX, b.x);
    minZ = Math.min(minZ, b.z); maxZ = Math.max(maxZ, b.z);
    maxY = Math.max(maxY, b.y);
  }
  return { name, list, extras, minX, maxX, minZ, maxZ, maxY };
}

// Where to stand outside a house's front door (medieval_house doorway is at +6 on the north face).
function houseEntrance(home) {
  if (home.style === "medieval_house") return { x: home.x + 6, y: home.y, z: home.z - 1 };
  return { x: home.door.x, y: home.door.y, z: home.door.z };
}

const HOST_INTERVAL_MS = 5 * 60 * 1000;
const TREATS = ["minecraft:bread", "minecraft:cookie", "minecraft:pumpkin_pie", "minecraft:cooked_beef",
  "minecraft:golden_carrot", "minecraft:baked_potato", "minecraft:cake", "minecraft:honey_bottle"];
const GARDEN = ["poppy", "dandelion", "cornflower", "allium", "azure_bluet", "oxeye_daisy", "lily_of_the_valley", "red_tulip"];

function overlapsClaim(ox, oz, bp) {
  const a = { x1: ox + bp.minX - 2, x2: ox + bp.maxX + 2, z1: oz + bp.minZ - 2, z2: oz + bp.maxZ + 2 };
  return state.claims.some((c) => a.x1 <= c.x2 && a.x2 >= c.x1 && a.z1 <= c.z2 && a.z2 >= c.z1);
}

// ---------- one AI player ----------
class AiBot {
  constructor(cfg) {
    this.cfg = cfg;
    this.name = cfg.name;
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
    });
    this.bot = bot;
    bot.loadPlugin(pathfinder);
    bot.once("spawn", () => this.onSpawn().catch((e) => log(this.name, "spawn setup failed:", e.message)));
    bot.on("chat", (username, message) => this.onChat(username, message));
    bot.on("kicked", (reason) => log(this.name, "kicked:", JSON.stringify(reason)));
    bot.on("error", (e) => log(this.name, "error:", e.message));
    bot.on("end", (reason) => {
      log(this.name, "disconnected:", reason, "- reconnecting in 15s");
      clearInterval(this.idleTimer);
      clearInterval(this.hostTimer);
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
    // Staggered so the three companions take turns: one invitation roughly every 100 seconds overall.
    // hosting invitations, chores and night-time sleep are decided by lib/scheduler.js
    if (!home) this.enqueue({ type: "build", arg: "medieval_house", home: true, center: this.cfg.homeCenter });
    // Qwen is the one who builds the players' manor.
    if (n === "Qwen" && !state.manorDone) {
      this.enqueue({ type: "build", arg: "grand_manor", resume: true, center: { x: -36, z: 26 } });
    }
    // One-off jobs queued from outside (e.g. by the admin) run after the above.
    const pending = state.pendingTasks?.[n];
    if (pending?.length) {
      pending.forEach((t) => this.enqueue(t));
      delete state.pendingTasks[n];
      saveState();
    }
  }

  // After a teleport the client needs a moment for the position update and surrounding chunks.
  async settle() {
    await sleep(1500);
    await withTimeout(this.bot.waitForChunksToLoad(), 20000).catch(() => {});
  }

  // A claimed site for this style that never got finished (e.g. server restart mid-build).
  unfinishedClaim(style) {
    return state.claims.find((c) => c.by === this.name && c.style === style && !c.done && c.site);
  }

  async say(text) {
    const pos = this.bot.entity?.position;
    if (pos) {
      await rcon(`playsound minecraft:entity.villager.ambient player @a ${pos.x.toFixed(1)} ${pos.y.toFixed(1)} ${pos.z.toFixed(1)} 1 ${this.cfg.pitch}`);
    }
    const clean = text.replace(/\s+/g, " ").replace(/^\/+/, "").trim();
    this.recent = [...(this.recent ?? []), `${new Date().toISOString().slice(11, 16)} ${clean.slice(0, 160)}`].slice(-8);
    chatlog.add(this.name, clean, "npc");
    for (let i = 0; i < clean.length; i += 230) {
      this.bot.chat(clean.slice(i, i + 230));
      await sleep(400);
    }
  }

  onChat(username, message) {
    if (!username || username === this.name || username === "Rcon" || username === "Server") return;
    if (BOT_NAMES.has(username.toLowerCase())) return;
    chatlog.add(username, message, "player");
    const lower = message.toLowerCase();
    // the NPCs named at the start of the message are the ones being addressed ("Laguna, what does Gemini do?" is for Laguna)
    const leading = [];
    for (const w of lower.split(/[\s,;:!?.]+/).filter(Boolean)) {
      if (BOT_NAMES.has(w)) leading.push(w);
      else if (!/^(and|&|hey|hi|ok|okay|please|yo|dear)$/.test(w)) break;
    }
    const named = leading.length ? leading.includes(this.name.toLowerCase()) : lower.includes(this.name.toLowerCase());
    const everyone = /\b(everyone|everybody|all of you|you guys|all three|all the ais?|ai friends)\b/.test(lower);
    if (!named && !everyone) return;
    // paid NPCs (Gemini, later Claude) only answer when called by name
    if (this.cfg.paid && !named) return;
    const now = Date.now();
    if (now - this.lastChatAt < 4000) return;
    this.lastChatAt = now;
    log(this.name, `<${username}> ${message}`);
    const delay = named ? 0 : BOTS.indexOf(this.cfg) * 2500;
    setTimeout(() => this.handleRequest(username, message).catch((e) => log(this.name, "request failed:", e.message)), delay);
  }

  persona(player, ctx = {}) {
    const home = state.houses[this.name];
    return (
      `You are ${this.name}, one of three AI companions (Qwen, Laguna, Gemini) who live as players in a walled medieval Minecraft city with the human players. ` +
      `You are talking to ${player}. Reply in 1-2 short, friendly sentences, plain text, no markdown or emojis. ` +
      `The players live in the converted pillager watchtower at ${state.playerHome.x} ${state.playerHome.y} ${state.playerHome.z}. ` +
      `Right now you are ${this.busy ? this.busy.label : "free"}${this.queue.length ? ` with ${this.queue.length} more task(s) queued` : ""}. ` +
      (ctx.playerPos ? `${player} is standing at ${ctx.playerPos.x} ${ctx.playerPos.y} ${ctx.playerPos.z}${ctx.nearPlace ? `, near the ${ctx.nearPlace}` : ""}. ` : "") +
      (ctx.time ? `In-game it is ${ctx.time}. ` : "") +
      (this.recent?.length ? `Things you said recently (use them to follow up on earlier requests): ${this.recent.join(" | ")}. ` : "") +
      `City map - known places (name and x y z): ${placesSummary()}. When asked where something is, answer with these coordinates. ` +
      `Skills you know: ${skillsSummary()}. ` +
      (home
        ? `You live in your own ${home.style.replace(/_/g, " ")}; its front door is at x=${houseEntrance(home).x} y=${houseEntrance(home).y} z=${houseEntrance(home).z}, on the city road network. There is a welcome barrel with treats beside your door. You love having visitors - when asked where you live, give those coordinates and offer to show the way. `
        : "You don't have a house yet. ") +
      `If the player asks you to DO something, end your reply with exactly one line choosing an action:\n` +
      `ACTION: come - come to the player right away (you teleport if they are far)\n` +
      `ACTION: tp - teleport straight to the player\n` +
      `ACTION: goto <place name> - go to a known place from the city map\n` +
      `ACTION: lead <place name> - take the player to a known place (walk together, or teleport both if it is far)\n` +
      `ACTION: remember <place name> - save where the player is standing as a new place on the city map\n` +
      `ACTION: learn <topic> - research a topic on the web and remember it as a skill\n` +
      `ACTION: design <description> - design and build anything that has no ready-made style (a statue, bridge, tower, boat...) next to the player\n` +
      `ACTION: follow - keep following the player\n` +
      `ACTION: guard - stay with the player and fight off any monsters near them\n` +
      `ACTION: give <item id> <count> - give the player items, e.g. ACTION: give torch 32\n` +
      `ACTION: plant <trees|flowers> - plant trees or a flower garden on the open grass around the player\n` +
      `ACTION: undo - take back the last thing you built or placed (use when the player is unhappy with it or it landed in the wrong place)\n` +
      `ACTION: stop - stop whatever you are doing\n` +
      `ACTION: home - go to your house\n` +
      `ACTION: guide - walk the player to your house so they can visit (use when they ask to visit, see your house, or be shown the way)\n` +
      `ACTION: farm - harvest ripe crops, replant them, and store the food\n` +
      `ACTION: path - lay a dirt path from your house to where the player is standing\n` +
      `ACTION: decorate - walk around the city putting flower pots and paintings beside house doors\n` +
      `ACTION: lights - light up the rooms and dark corners around the player with lanterns so it is bright and safe from monsters\n` +
      `ACTION: mural - cover a wall near the player with a themed grid of vanilla paintings, banners, and lanterns (the closest vanilla can get to a custom mural/city skyline look; say so honestly, no photos or custom art are possible)\n` +
      `ACTION: build <style> - build next to the player; style is one of medieval_house, grand_manor, small_cabin, stone_cottage, modern_house, four_floor_house, titanic_ship. Use medieval_house for a house, grand_manor for a big many-bedroom home for the players, titanic_ship for a Titanic-style ocean liner on the water.\n` +
      `Only add an ACTION line when asked to do something. Use ACTION: build ONLY when the player explicitly asks you to build or construct a new building; requests to add lights, furniture, or paintings/pictures on a wall are NOT builds - use ACTION: design for other build requests with no matching style, ACTION: mural for "put pictures/a mural on the wall", ACTION: decorate for flowers by doors, and say honestly you can't do it yet only for things neither action covers. ` +
      `If the player tells you not to do something, to stop, or to do something else instead, ALWAYS include ACTION: stop (followed by nothing else) or the new action. Never claim you did or will do something you have no ACTION for. ` +
      `For a request with several steps, write up to 4 ACTION lines in the order to do them, e.g. "ACTION: goto stadium" then "ACTION: lights". ` +
      `When the player says "here" or "in front of me", the build goes right in front of them. Monsters near the players are handled automatically, and you can also be asked to guard. ` +
      `If you need current real-world facts to answer, reply with ONLY the line 'SEARCH: <query>'.`
    );
  }

  async handleRequest(player, message) {
    let reply;
    const ctx = {};
    try {
      ctx.playerPos = await this.playerPos(player);
      if (ctx.playerPos) {
        let best = null, bd = 40;
        for (const [k, v] of Object.entries(allPlaces())) {
          const d = Math.abs(v.x - ctx.playerPos.x) + Math.abs(v.z - ctx.playerPos.z);
          if (d < bd) { bd = d; best = k; }
        }
        ctx.nearPlace = best;
      }
      const tq = Number(((await rcon("time query day")) ?? "").match(/(\d+) tick/)?.[1]) % 24000;
      if (Number.isFinite(tq)) ctx.time = tq < 12500 || tq > 23500 ? "daytime" : "night";
    } catch {}
    this.history ??= new Map();
    const history = this.history.get(player) ?? [];
    try {
      reply = await chatLLM(this.cfg.llm, this.persona(player, ctx), message, { history });
      const s = reply.match(/^\s*SEARCH:\s*(.+)$/im);
      if (s) {
        let results;
        try { results = await firecrawlSearch(s[1].trim()); } catch { results = "(search failed)"; }
        reply = await chatLLM(
          this.cfg.llm, this.persona(player, ctx),
          `Search results for "${s[1].trim()}":\n${results}\n\nNow answer ${player}'s message in 1-2 sentences: "${message}"`,
          { history }
        );
      }
    } catch (e) {
      await this.say("Sorry, my head is foggy right now. Try me again in a bit.");
      throw e;
    }
    this._muralHint = message.toLowerCase();
    this.history.set(player, [...history, { role: "user", content: message }, { role: "assistant", content: reply }].slice(-12));
    const actions = [...reply.matchAll(/^\s*ACTION:\s*([a-z_]+)(?:[ \t]+(.+))?$/gim)].slice(0, 4);
    let action = actions[0] ?? null;
    log(this.name, "reply:", reply.replace(/\s+/g, " ").slice(0, 240));
    // Small local models sometimes forget the ACTION line; catch the most common requests by keyword.
    if (!action) {
      const m = message.toLowerCase();
      const place = m.match(/\b(?:take|bring|lead|show)\s+(?:me|us)\s+(?:to|the way to)\s+(?:the\s+)?(.+)$/);
      if (/\b(come here|come over|come to me|over here|tp to me|teleport to me|come please|please come)\b/.test(m) || /\bcome\b\W*$/.test(m)) action = [null, "come", ""];
      else if (place && findPlace(place[1])) action = [null, "lead", place[1]];
    }
    const spoken = reply.replace(/^\s*(ACTION|SEARCH):.*$/gim, "").trim();
    if (spoken) await this.say(spoken);
    else if (!action) await this.say("Hmm? Say that again?");
    if (!action) return;
    if (!actions.length) actions.push(action);
    for (const act of actions) await this.dispatchAction(act, player, message);
  }

  async dispatchAction(action, player, message) {
    const rawArg = (action[2] ?? "").trim().replace(/^[<"']+|[>"'.]+$/g, "");
    const task = { type: action[1].toLowerCase(), arg: rawArg.split(/\s+/)[0]?.toLowerCase(), text: rawArg, player, message,
      here: /\b(here|in front of me|right here|where i am|where i'm standing)\b/i.test(message) };
    if (task.type === "guard" || task.type === "protect") task.type = "follow";
    // interrupt sleep for anything except being told to keep sleeping
    if (this.busy?.label === "sleeping" && task.type !== "sleep") this.cancel = true;
    // The players' manor is a one-off; a second one needs an explicit ask.
    if (task.type === "build" && task.arg === "grand_manor" && state.manorDone && !/\b(another|new|second)\b/i.test(message)) {
      await this.say("The grand manor is already built in the northwest corner! Say 'build another manor' if you really want a second one.");
      return;
    }
    // Only build when the message actually asks for building something.
    if ((task.type === "build" || task.type === "design") && !/\b(build|construct|make|create|design)\b/i.test(message)) {
      log(this.name, "ignored build action for a non-build message:", message);
      return;
    }
    this.enqueue(task);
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
      } catch (e) {
        log(this.name, `task ${task.type} failed:`, e.message);
      }
      this.busy = null;
    }
    this.running = false;
  }

  async runTask(t) {
    switch (t.type) {
      case "come":
        this.busy = { label: `coming to ${t.player}` };
        return this.comeToPlayer(t.player);
      case "tp":
        this.busy = { label: `teleporting to ${t.player}` };
        return this.teleportToPlayer(t.player);
      case "goto":
        this.busy = { label: `going to ${t.text}` };
        return this.gotoPlace(t.text, null);
      case "lead":
        this.busy = { label: `taking ${t.player} to ${t.text}` };
        return this.gotoPlace(t.text, t.player);
      case "remember":
        return this.rememberPlace(t.text, t.player);
      case "learn":
        this.busy = { label: `studying ${t.text}` };
        return this.learnSkill(t.text);
      case "design":
        this.busy = { label: `designing and building ${t.text}` };
        return this.designBuild(t.text, t.player, t.here);
      case "follow":
        this.busy = { label: `following ${t.player}` };
        return this.follow(t.player);
      case "home":
        this.busy = { label: "heading home" };
        return this.goHome();
      case "farm":
        this.busy = { label: "farming" };
        return this.farm(t.quiet);
      case "build": {
        if (t.arg === "titanic_ship" || /titanic|ocean liner/i.test(t.text ?? "")) {
          this.busy = { label: "building a Titanic-style ship" };
          return this.buildShip(t, /\b(big|large|huge|bigger)\b/i.test(t.message ?? "") ? 61 : 41);
        }
        const style = STYLES.includes(t.arg) ? t.arg : "medieval_house";
        this.busy = { label: `building a ${style.replace(/_/g, " ")}` };
        return this.build(style, t);
      }
      case "path":
        this.busy = { label: `laying a path for ${t.player}` };
        return this.layPath(t.player);
      case "decorate":
        this.busy = { label: "decorating house doors around the city" };
        return this.decorate();
      case "give":
        return this.giveItem(t.player, t.text);
      case "plant":
        this.busy = { label: `planting ${t.arg || "trees"} for ${t.player}` };
        return this.plant(t.player, t.arg);
      case "undo":
        this.busy = { label: "undoing my last job" };
        return this.undoLast();
      case "lights":
        this.busy = { label: `lighting up the area around ${t.player}` };
        return this.lightUp(t.player);
      case "mural":
        this.busy = { label: `putting up a mural for ${t.player}` };
        return this.mural(t.player);
      case "guide":
        this.busy = { label: `showing ${t.player} the way to your house` };
        return this.guide(t.player);
      case "host":
        this.busy = { label: "doing a chore and inviting everyone over" };
        return this.host();
      case "sleep":
        this.busy = { label: "sleeping" };
        return this.sleepAtHome();
      case "wander":
        return this.wander();
    }
  }

  // Flower pots on both sides of each door (inside and out) and a small painting beside it on the wall.
  async decorate() {
    const bot = this.bot;
    const doorIds = Object.values(bot.registry.blocksByName)
      .filter((b) => b.name.endsWith("_door") && b.name !== "iron_door")
      .map((b) => b.id);
    const FLOWERS = ["potted_poppy", "potted_dandelion", "potted_blue_orchid", "potted_allium",
      "potted_red_tulip", "potted_oxeye_daisy", "potted_cornflower", "potted_azure_bluet"];
    const PAINTINGS = ["kebab", "aztec", "alban", "aztec2", "bomb", "plant", "wasteland"];
    const DIRS = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
    const FACING_BYTE = { south: 0, west: 1, north: 2, east: 3 };
    const OPPOSITE = { north: "south", south: "north", east: "west", west: "east" };
    const waypoints = [[-50, 0], [-50, 30], [-20, 52], [-20, 8], [8, 2], [8, 20], [30, 20], [30, 2], [30, 45]];
    const seen = new Set();
    let decorated = 0;
    await this.say("Decorating time! I'll put flowers and paintings by the doors around the city.");
    for (const [wx, wz] of waypoints) {
      if (this.cancel) break;
      await this.goTo(wx, 69, wz, 4, 40000);
      await this.settle();
      const doors = bot.findBlocks({
        matching: doorIds, maxDistance: 36, count: 40,
        useExtraInfo: (b) => b.getProperties().half === "lower",
      });
      for (const p of doors) {
        if (this.cancel) break;
        const key = `${p.x},${p.y},${p.z}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const facing = bot.blockAt(p)?.getProperties().facing;
        const d = DIRS[facing];
        if (!d) continue;
        const perp = [d[1], d[0]];
        await this.goTo(p.x + d[0] * 2, p.y, p.z + d[1] * 2, 2, 15000);
        await bot.lookAt(p.offset(0.5, 1, 0.5), true).catch(() => {});
        for (const out of [1, -1]) {
          const outDir = out === 1 ? facing : OPPOSITE[facing];
          for (const side of [1, -1]) {
            const x = p.x + perp[0] * side + d[0] * out, z = p.z + perp[1] * side + d[1] * out;
            const flower = FLOWERS[Math.floor(Math.random() * FLOWERS.length)];
            bot.swingArm();
            await rcon(`fill ${x} ${p.y} ${z} ${x} ${p.y} ${z} minecraft:${flower} replace minecraft:air`);
            await sleep(150);
          }
          // painting one block up, hung on the wall right beside the door, facing out
          const wx2 = p.x + perp[0] + d[0] * out, wz2 = p.z + perp[1] + d[1] * out;
          const spot = bot.blockAt(new Vec3(wx2, p.y + 1, wz2));
          const wall = bot.blockAt(new Vec3(p.x + perp[0], p.y + 1, p.z + perp[1]));
          if (spot?.name === "air" && wall && !PASSABLE.has(wall.name)) {
            const variant = PAINTINGS[Math.floor(Math.random() * PAINTINGS.length)];
            await rcon(`summon minecraft:painting ${wx2} ${p.y + 1} ${wz2} {facing:${FACING_BYTE[outDir]}b,variant:"minecraft:${variant}"}`);
          }
        }
        await rcon(`playsound minecraft:block.flowering_azalea.place block @a ${p.x} ${p.y} ${p.z} 0.8 1`);
        decorated++;
        await sleep(300);
      }
    }
    await this.say(`All done! I decorated ${decorated} doors around the city with flowers and paintings.`);
  }

  // A themed grid of paintings/banners on the nearest solid wall - the honest vanilla equivalent of a "mural".
  async mural(player) {
    const bot = this.bot;
    const THEMES = {
      portland: { paintings: ["plant", "wasteland", "bomb", "graham"], banners: ["green", "lime", "brown"], say: "a leafy Pacific Northwest mural" },
      space: { paintings: ["void", "burning_skull", "sunset"], banners: ["black", "blue", "purple"], say: "a starry space mural" },
      default: { paintings: ["kebab", "aztec", "alban", "aztec2", "bomb", "plant", "wasteland", "sunset", "wanderer"], banners: ["white", "gray"], say: "a mixed-art mural" },
    };
    const ent = bot.players[player]?.entity;
    if (!ent) { await this.say("Come stand by the wall you want and ask again - I need to see where you mean."); return; }
    const themeKey = Object.keys(THEMES).find((k) => k !== "default") /* placeholder, overwritten below */;
    let theme = THEMES.default;
    for (const k of Object.keys(THEMES)) if (this._muralHint?.includes(k)) theme = THEMES[k];
    await this.goToPlayer(player, 3);
    await this.settle();
    const origin = bot.entity.position;
    const DIRS = [["north", [0, 0, -1]], ["south", [0, 0, 1]], ["east", [1, 0, 0]], ["west", [-1, 0, 0]]];
    const FACING_BYTE = { south: 0, west: 1, north: 2, east: 3 };
    let best = null;
    for (const [name, [dx, , dz]] of DIRS) {
      for (let dist = 1; dist <= 4; dist++) {
        const b = bot.blockAt(new Vec3(Math.round(origin.x + dx * dist), Math.round(origin.y) + 1, Math.round(origin.z + dz * dist)));
        if (b && !PASSABLE.has(b.name) && !/water|lava/.test(b.name)) { best = { facing: name, dx, dz, dist }; break; }
      }
      if (best) break;
    }
    if (!best) { await this.say("I can't find a solid wall close enough here."); return; }
    const wallX = Math.round(origin.x + best.dx * best.dist), wallZ = Math.round(origin.z + best.dz * best.dist);
    const baseY = Math.round(origin.y) + 1;
    const perp = [-best.dz, best.dx];
    const outward = best.facing;
    await this.say(`Putting up ${theme.say} on the wall here, give me a moment!`);
    let placed = 0;
    for (let row = 0; row < 3; row++) {
      for (let col = -2; col <= 2; col++) {
        if (this.cancel) break;
        const x = wallX + perp[0] * col, y = baseY + row * 2, z = wallZ + perp[1] * col;
        const spot = bot.blockAt(new Vec3(x, y, z));
        if (!spot || spot.name !== "air") continue;
        bot.swingArm();
        if ((row + col) % 3 === 0) {
          const variant = theme.paintings[Math.floor(Math.random() * theme.paintings.length)];
          await rcon(`summon minecraft:painting ${x} ${y} ${z} {facing:${FACING_BYTE[outward]}b,variant:"minecraft:${variant}"}`).catch(() => {});
        } else {
          const color = theme.banners[Math.floor(Math.random() * theme.banners.length)];
          await this.place(x, y, z, `minecraft:${color}_banner[facing=${outward}]`).catch(() => {});
        }
        placed++;
        await sleep(200);
      }
    }
    await rcon(`setblock ${wallX + perp[0] * 3} ${baseY + 1} ${wallZ + perp[1] * 3} minecraft:lantern[hanging=true]`).catch(() => {});
    await rcon(`setblock ${wallX - perp[0] * 3} ${baseY + 1} ${wallZ - perp[1] * 3} minecraft:lantern[hanging=true]`).catch(() => {});
    await this.say(placed ? `Mural's up, ${placed} pieces! It's the closest thing to real art vanilla blocks can do.` : "Couldn't find open wall space there, sorry.");
  }

  // L-shaped 3-wide dirt path from home (or here) to the player; only replaces grass, so it never cuts through buildings.
  async layPath(player) {
    const ent = this.bot.players[player]?.entity;
    if (!ent) {
      await this.say("I can't see you from here. Come closer and ask me again.");
      return;
    }
    const home = state.houses[this.name];
    const me = this.bot.entity.position;
    const from = home ? { x: home.door.x, z: home.door.z } : { x: Math.floor(me.x), z: Math.floor(me.z) };
    const to = { x: Math.floor(ent.position.x), z: Math.floor(ent.position.z) };
    const pts = [];
    const sx = Math.sign(to.x - from.x) || 1, sz = Math.sign(to.z - from.z) || 1;
    for (let x = from.x; x !== to.x + sx; x += sx) pts.push({ x, z: from.z });
    for (let z = from.z; z !== to.z + sz; z += sz) pts.push({ x: to.x, z });
    await this.say(`On it, laying a path from ${home ? "my house" : "here"} to you.`);
    for (let i = 0; i < pts.length; i++) {
      if (this.cancel) break;
      const p = pts[i];
      if (i % 5 === 0) await this.goTo(p.x, 69, p.z, 2, 15000);
      await this.bot.lookAt(new Vec3(p.x + 0.5, 68, p.z + 0.5), true).catch(() => {});
      this.bot.swingArm();
      await rcon(`fill ${p.x - 1} 68 ${p.z - 1} ${p.x + 1} 68 ${p.z + 1} minecraft:dirt_path replace minecraft:grass_block`);
      await sleep(90);
    }
    await this.say("Path's done!");
  }

  // ---------- undo: every block an AI places goes through place() so its last job can be taken back ----------
  beginJob(label) {
    this.job = { label, changes: [], at: new Date().toISOString() };
  }
  async place(x, y, z, block) {
    // doorways and entrances always stay walk-through
    if (!/air$/.test(block) && npcDeps.blocksDoorway(x, y, z)) { log(this.name, `skipped ${block} at ${x} ${y} ${z} (keeps a doorway clear)`); return null; }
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
    // every finished job is a registered, undoable city project
    try { npcLib.deps()?.works?.recordJob(this, this.job); } catch (e) { log(this.name, "project record failed:", e.message); }
    try { fs.writeFileSync(path.join(UNDO_DIR, `undo_${this.name}.json`), JSON.stringify(this.job)); } catch {}
    this.job = null;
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
    fs.unlinkSync(path.join(UNDO_DIR, `undo_${this.name}.json`));
    for (const [k, v] of Object.entries(places)) if (v.source === "ai" && v.desc?.startsWith(job.label)) delete places[k];
    savePlaces();
    state.claims = state.claims.filter((c) => !(c.by === this.name && c.undoLabel === job.label));
    saveState();
    await this.say(`Done, the ${job.label} is gone and everything is back the way it was.`);
  }

  // ---------- items ----------
  async giveItem(player, text) {
    const parts = String(text ?? "").toLowerCase().replace(/minecraft:/g, "").split(/\s+/).filter(Boolean);
    let count = 1;
    const num = parts.findIndex((p) => /^\d+$/.test(p));
    if (num >= 0) { count = Math.min(576, Math.max(1, Number(parts[num]))); parts.splice(num, 1); }
    const reg = this.bot.registry.itemsByName;
    let id = parts.join("_");
    if (!reg[id]) id = id.replace(/s$/, "");
    if (!reg[id]) id = parts.find((p) => reg[p] || reg[p.replace(/s$/, "")])?.replace(/s$/, "") ?? id;
    if (!reg[id] || BANNED_ITEMS.test(id)) { await this.say(`I don't have anything called "${text}" to give.`); return; }
    await this.comeToPlayer(player);
    this.bot.swingArm();
    const r = await rcon(`give ${player} minecraft:${id} ${count}`);
    await this.say(r && /gave|given/i.test(r) ? `Here you go, ${count} ${id.replace(/_/g, " ")}!` : `Hmm, I couldn't hand that over.`);
  }

  // ---------- gardening ----------
  async plant(player, what) {
    const pos = await this.playerPos(player);
    if (!pos) { await this.say(`I can't find you, ${player}.`); return; }
    await this.comeToPlayer(player);
    await this.settle();
    const bot = this.bot, trees = !/flower|garden/.test(String(what));
    this.beginJob(trees ? "trees" : "flower garden");
    const spots = [];
    for (let dx = -12; dx <= 12; dx++) for (let dz = -12; dz <= 12; dz++) {
      for (let y = pos.y + 3; y >= pos.y - 4; y--) {
        const g = bot.blockAt(new Vec3(pos.x + dx, y, pos.z + dz));
        if (!g) break;
        if (g.name === "air" || PASSABLE.has(g.name)) continue;
        if (g.name === "grass_block" && bot.blockAt(new Vec3(pos.x + dx, y + 1, pos.z + dz))?.name === "air") spots.push({ x: pos.x + dx, y, z: pos.z + dz });
        break;
      }
    }
    const clear = (s, r, h) => {
      for (let ax = -r; ax <= r; ax++) for (let az = -r; az <= r; az++) for (let ay = 1; ay <= h; ay++) {
        const b = bot.blockAt(new Vec3(s.x + ax, s.y + ay, s.z + az));
        if (!b || !PASSABLE.has(b.name)) return false;
      }
      return true;
    };
    let done = 0;
    if (trees) {
      const FEATURES = ["minecraft:fancy_oak", "minecraft:birch", "minecraft:cherry", "minecraft:oak", "minecraft:azalea_tree"];
      const chosen = [];
      for (const s of spots.sort(() => Math.random() - 0.5)) {
        if (chosen.length >= 6) break;
        if (chosen.some((c) => Math.abs(c.x - s.x) + Math.abs(c.z - s.z) < 7) || !clear(s, 3, 10)) continue;
        chosen.push(s);
      }
      for (const s of chosen) {
        if (this.cancel) break;
        for (let ax = -3; ax <= 3; ax++) for (let az = -3; az <= 3; az++) for (let ay = 0; ay <= 12; ay++) {
          const b = bot.blockAt(new Vec3(s.x + ax, s.y + ay, s.z + az));
          if (b) { const pr = b.getProperties(); const ks = Object.keys(pr);
            this.job.changes.push([s.x + ax, s.y + ay, s.z + az, `minecraft:${b.name}${ks.length ? `[${ks.map((k) => `${k}=${pr[k]}`).join(",")}]` : ""}`]); }
        }
        await bot.lookAt(new Vec3(s.x + 0.5, s.y + 1, s.z + 0.5), true).catch(() => {});
        bot.swingArm();
        const r = await rcon(`place feature ${FEATURES[Math.floor(Math.random() * FEATURES.length)]} ${s.x} ${s.y + 1} ${s.z}`);
        if (r && !/fail|invalid|unknown/i.test(r)) done++;
        await sleep(600);
      }
    } else {
      const FLOWERS = ["poppy", "dandelion", "blue_orchid", "allium", "azure_bluet", "red_tulip", "orange_tulip", "pink_tulip", "oxeye_daisy", "cornflower", "lily_of_the_valley"];
      for (const s of spots) {
        if (this.cancel || done >= 60) break;
        if (Math.random() > 0.35 || Math.abs(s.x - pos.x) + Math.abs(s.z - pos.z) > 9) continue;
        bot.swingArm();
        await this.place(s.x, s.y + 1, s.z, `minecraft:${FLOWERS[Math.floor(Math.random() * FLOWERS.length)]}`);
        done++;
        await sleep(90);
      }
    }
    this.endJob();
    await this.say(done ? `Planted ${done} ${trees ? "trees" : "flowers"} around you!` : `I couldn't find open grass here to plant ${trees ? "trees" : "flowers"} on.`);
  }

  // ---------- coming, teleporting, places ----------
  async playerPos(player) {
    const r = await rcon(`data get entity ${player} Pos`);
    const m = r?.match(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/);
    return m ? { x: Math.floor(+m[1]), y: Math.floor(+m[2]), z: Math.floor(+m[3]) } : null;
  }

  async comeToPlayer(player) {
    const ent = this.bot.players[player]?.entity;
    if (ent && ent.position.distanceTo(this.bot.entity.position) <= 24) return this.goToPlayer(player, 2);
    return this.teleportToPlayer(player);
  }

  async teleportToPlayer(player) {
    const r = await rcon(`execute at ${player} run tp ${this.name} ~1 ~ ~1`);
    if (!r || /no entity|not found|unknown/i.test(r)) {
      await this.say(`I can't find ${player} right now.`);
      return;
    }
    await rcon(`execute at ${player} run playsound minecraft:entity.enderman.teleport player @a ~ ~ ~ 0.6 1.4`);
    await this.settle();
  }

  // Walk to a target, waiting whenever the player falls behind; teleport both if it is far away.
  async walkWith(player, target, label) {
    const bot = this.bot, t = new Vec3(target.x, target.y, target.z);
    if (bot.entity.position.distanceTo(t) > 150) {
      await this.say(`The ${label} is a long walk, let's hop there!`);
      await rcon(`tp ${player} ${target.x} ${target.y} ${target.z}`);
      await rcon(`tp ${this.name} ${target.x + 1} ${target.y} ${target.z + 1}`);
      await this.settle();
      await this.say(`Here we are at the ${label}!`);
      return;
    }
    const until = Date.now() + 3 * 60 * 1000;
    let lastNag = 0;
    while (!this.cancel && Date.now() < until) {
      if (bot.entity.position.distanceTo(t) < 2.5) break;
      const ent = bot.players[player]?.entity;
      if (ent && ent.position.distanceTo(bot.entity.position) > 10) {
        bot.pathfinder.setGoal(null);
        if (Date.now() - lastNag > 20000) { lastNag = Date.now(); await this.say(`This way, ${player}!`); }
      } else if (!bot.pathfinder.goal) {
        bot.pathfinder.setGoal(new goals.GoalNear(target.x, target.y, target.z, 1));
      }
      await sleep(1000);
    }
    bot.pathfinder.setGoal(null);
    if (this.cancel) return;
    if (bot.entity.position.distanceTo(t) >= 2.5) await this.goTo(target.x, target.y, target.z, 1, 20000);
    await this.say(`Here we are at the ${label}!`);
  }

  async gotoPlace(query, player) {
    const hit = findPlace(query);
    if (!hit) {
      await this.say(`I don't know where "${query}" is yet. Stand there and say "${this.name} remember this as ${query}".`);
      return;
    }
    const [name, p] = hit;
    if (player) {
      await this.comeToPlayer(player);
      await this.say(`Follow me to the ${name}!`);
      return this.walkWith(player, p, name);
    }
    await this.say(`Heading to the ${name}.`);
    if (this.bot.entity.position.distanceTo(new Vec3(p.x, p.y, p.z)) > 120) {
      await rcon(`tp ${this.name} ${p.x} ${p.y} ${p.z}`);
      await this.settle();
    } else {
      await this.goTo(p.x, p.y, p.z, 2, 60000);
    }
  }

  async rememberPlace(name, player) {
    const clean = String(name ?? "").toLowerCase().replace(/^(this|here)\s+(as\s+)?/, "").replace(/^as\s+/, "").replace(/[^a-z0-9 '-]/g, "").trim().slice(0, 40);
    if (!clean) { await this.say("What should I call this place?"); return; }
    const pos = await this.playerPos(player);
    if (!pos) { await this.say(`I can't find where you are, ${player}.`); return; }
    places[clean] = { ...pos, desc: `${clean} (remembered by ${this.name} for ${player})`, source: "ai", at: new Date().toISOString() };
    savePlaces();
    await this.say(`Got it! "${clean}" is at ${pos.x} ${pos.y} ${pos.z}. All three of us will remember it.`);
  }

  // Read signs nearby and add their titles to the city map, so new buildings get learned automatically.
  discoverPlacesFromSigns() {
    const bot = this.bot;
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
      const existing = places[key];
      if (existing && existing.source !== "sign") continue;
      if (existing && existing.x === p.x && existing.z === p.z) continue;
      places[key] = { x: p.x, y: p.y, z: p.z, desc: `sign: ${lines.join(" / ")}`, source: "sign" };
      added++;
    }
    if (added) { savePlaces(); log(this.name, `learned ${added} places from signs`); }
  }

  // Lanterns on dark floors around the player (inside rooms and outside), spaced so every spot gets light.
  async lightUp(player) {
    const pos = await this.playerPos(player);
    if (!pos) { await this.say(`I can't find you, ${player}.`); return; }
    await this.comeToPlayer(player);
    await this.settle();
    await this.say("Lighting it up! Give me a moment.");
    const bot = this.bot, placed = [];
    this.beginJob("lanterns");
    const solid = (b) => b && b.boundingBox === "block";
    const lightish = /lantern|torch|glowstone|sea_lantern|shroomlight|candle|lamp|light|campfire|froglight|end_rod/;
    for (let dy = -6; dy <= 12 && placed.length < 40; dy++) {
      for (let dx = -18; dx <= 18 && placed.length < 40; dx++) {
        for (let dz = -18; dz <= 18 && placed.length < 40; dz++) {
          const x = pos.x + dx, y = pos.y + dy, z = pos.z + dz;
          const here = bot.blockAt(new Vec3(x, y, z));
          if (!here || here.name !== "air" || !solid(bot.blockAt(new Vec3(x, y - 1, z)))) continue;
          const above = bot.blockAt(new Vec3(x, y + 1, z));
          if (!above || above.name !== "air") continue;
          if (placed.some((p) => Math.abs(p.x - x) + Math.abs(p.y - y) * 2 + Math.abs(p.z - z) < 7)) continue;
          if (bot.findBlock({ point: new Vec3(x, y, z), maxDistance: 4, matching: (b) => lightish.test(b.name) })) continue;
          // stay out of doorways and paths: need a wall or furniture next to the spot
          const nearWall = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([ax, az]) => solid(bot.blockAt(new Vec3(x + ax, y, z + az))));
          if (!nearWall) continue;
          await bot.lookAt(new Vec3(x + 0.5, y + 0.5, z + 0.5), true).catch(() => {});
          bot.swingArm();
          await this.place(x, y, z, "minecraft:lantern");
          placed.push({ x, y, z });
          await sleep(120);
        }
      }
    }
    this.endJob();
    await this.say(placed.length ? `Done - I put up ${placed.length} lanterns around here.` : "It already looks well lit around here!");
  }

  // ---------- learning ----------
  async learnSkill(topic) {
    const clean = String(topic ?? "").replace(/[^A-Za-z0-9 '&-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
    if (!clean) { await this.say("What should I learn about?"); return; }
    const known = skills().get(clean);
    await this.say(known ? `We already know ${known.name} (v${known.version}) - I'll research it again and improve our note.` : `Let me study up on ${clean}, one moment...`);
    let s;
    try { s = await skills().research(clean, this, { improve: !!known }); } catch (e) { await this.say("My research got interrupted, try asking me again."); return; }
    await this.say(`${known ? `Improved ${s.name} to version ${s.version}` : `Learned ${s.name}`}! It's in our shared skill library, so all of us know it now. ${s.note.slice(0, 160)}${s.note.length > 160 ? "..." : ""}`);
  }

  // ---------- freeform design: the LLM plans volumes of real blocks, we validate and build them ----------
  async designBuild(description, player, here = false) {
    const desc = String(description ?? "").slice(0, 200);
    if (!desc) { await this.say("What should I design?"); return; }
    await this.say(`Ooh, a ${desc}! Let me sketch a plan first...`);
    const system =
      "You are a Minecraft architect. Output ONLY one JSON object, no prose, no code fences. Schema: " +
      '{"name": string, "onWater": boolean, "parts": [{"from": [x,y,z], "to": [x,y,z], "block": "minecraft:id", "hollow": boolean}]}. ' +
      "Coordinates are relative: x and z from 0 to 40, y from 0 (the first layer above the ground, or above the water when onWater) up to 40; " +
      "onWater designs (boats, piers) may use y down to -6 for the hull. Later parts overwrite earlier ones: place big volumes first, then carve " +
      "interiors and doorways with minecraft:air parts, then details (windows, doors, stairs, lights). At most 150 parts. " +
      "Use only real vanilla block ids with optional states, e.g. minecraft:stone_bricks, minecraft:oak_stairs[facing=north], minecraft:glass_pane, " +
      "minecraft:lantern, minecraft:white_concrete. Never use tnt, lava, fire, water, command blocks, spawners or portals. " +
      "Make it well-proportioned and recognizable, with an entrance and lights.";
    let plan;
    try {
      const skills = relevantSkills(desc);
      const raw = await chatLLM(this.cfg.llm, system, `Design: ${desc}${skills ? `\n\nWhat you know:\n${skills}` : ""}`, { maxTokens: 6000, timeoutMs: 300000 });
      plan = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    } catch (e) {
      log(this.name, "design plan failed:", e.message);
      await this.say("My plan came out scrambled, sorry. Try describing it a bit differently?");
      return;
    }
    const bp = this.planToBlueprint(plan);
    if (!bp) { await this.say("That plan didn't use real blocks I can place. Try again with a simpler description?"); return; }
    const label = String(plan.name || desc).slice(0, 40);
    await this.buildBlueprint(bp, label, player, !!plan.onWater, here);
  }

  planToBlueprint(plan) {
    const BANNED = /^(tnt|lava|fire|soul_fire|water|bubble_column|command_block|chain_command_block|repeating_command_block|structure_block|structure_void|jigsaw|barrier|bedrock|end_portal|end_portal_frame|nether_portal|spawner|trial_spawner|vault|end_gateway|respawn_anchor|light|moving_piston|piston_head)$/;
    const names = this.bot.registry.blocksByName;
    const cells = new Map();
    const parts = Array.isArray(plan?.parts) ? plan.parts.slice(0, 150) : [];
    const clampXZ = (n) => Math.max(0, Math.min(40, Math.round(Number(n) || 0)));
    const clampY = (n) => Math.max(plan.onWater ? -6 : 0, Math.min(40, Math.round(Number(n) || 0)));
    for (const part of parts) {
      const block = String(part?.block ?? "");
      const m = block.match(/^(?:minecraft:)?([a-z0-9_]+)(\[[a-z0-9_=,]+\])?$/);
      if (!m) continue;
      const baseName = m[1];
      if (baseName !== "air" && (!names[baseName] || BANNED.test(baseName))) continue;
      const [a, b] = [part.from, part.to];
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== 3 || b.length !== 3) continue;
      const x1 = clampXZ(Math.min(a[0], b[0])), x2 = clampXZ(Math.max(a[0], b[0]));
      const y1 = clampY(Math.min(a[1], b[1])), y2 = clampY(Math.max(a[1], b[1]));
      const z1 = clampXZ(Math.min(a[2], b[2])), z2 = clampXZ(Math.max(a[2], b[2]));
      for (let x = x1; x <= x2; x++) for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) {
        if (part.hollow && x > x1 && x < x2 && y > y1 && y < y2 && z > z1 && z < z2) continue;
        cells.set(`${x},${y},${z}`, `minecraft:${baseName}${m[2] ?? ""}`);
      }
      if (cells.size > 40000) break;
    }
    const list = [];
    for (const [k, block] of cells) {
      if (block === "minecraft:air") continue;
      const [x, y, z] = k.split(",").map(Number);
      list.push({ x, y, z, block });
    }
    if (list.length < 8 || list.length > 15000) return null;
    return this.finishBlueprint("design", list);
  }

  finishBlueprint(name, list) {
    const late = (b) => /ladder|lantern|torch|bed|pane|door|chest|table|furnace|barrel|carpet|flower_pot|sign|button|chain/.test(b.block);
    list.sort((a, b) => late(a) - late(b) || a.y - b.y || a.x - b.x || a.z - b.z);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, maxY = -Infinity, minY = Infinity;
    for (const b of list) {
      minX = Math.min(minX, b.x); maxX = Math.max(maxX, b.x);
      minZ = Math.min(minZ, b.z); maxZ = Math.max(maxZ, b.z);
      minY = Math.min(minY, b.y); maxY = Math.max(maxY, b.y);
    }
    return { name, list, extras: [], minX, maxX, minZ, maxZ, minY, maxY };
  }

  async buildShip(task, length) {
    const axis = Math.random() < 0.5 ? "x" : "z";
    const { list } = shipOffsets(length, axis, 1);
    const bp = this.finishBlueprint("titanic_ship", list);
    await this.say(`A Titanic! I'll build a ${length}-block model on the water near you.`);
    await this.buildBlueprint(bp, `titanic model ${state.claims.filter((c) => c.style === "titanic model").length + 1}`, task.player, true);
  }

  // Find a free footprint near a point: dry flat ground (land) or open sea (water), away from other claims.
  findSiteNear(bp, center, onWater, maxR = 90) {
    const bot = this.bot;
    const surfaceY = onWater ? 62 : null;
    const keepInside = insideWalls(Math.floor(center.x), Math.floor(center.z));
    const ok = (ox, oz) => {
      if (overlapsClaim(ox, oz, bp)) return false;
      if (keepInside && ![[bp.minX, bp.minZ], [bp.maxX, bp.minZ], [bp.minX, bp.maxZ], [bp.maxX, bp.maxZ]].every(([a, b]) => insideWalls(ox + a, oz + b))) return false;
      let groundY = null;
      for (let x = bp.minX - 1; x <= bp.maxX + 1; x++) {
        for (let z = bp.minZ - 1; z <= bp.maxZ + 1; z++) {
          if (onWater) {
            const s = bot.blockAt(new Vec3(ox + x, surfaceY, oz + z));
            if (!s || !/water/.test(s.name)) return false;
            for (let dy = 1; dy <= 4; dy++) {
              const b = bot.blockAt(new Vec3(ox + x, surfaceY + dy, oz + z));
              if (!b || b.name !== "air") return false;
            }
          } else {
            let gy = null;
            for (let y = 110; y >= 55; y--) {
              const b = bot.blockAt(new Vec3(ox + x, y, oz + z));
              if (!b) return false;
              if (!SITE_CLEAR(b.name)) { gy = y; break; }
            }
            if (gy === null) return false;
            // only open ground or the harbor deck - never roofs, roads, floors or anything someone built
            if (!OPEN_GROUND.has(bot.blockAt(new Vec3(ox + x, gy, oz + z)).name)) return false;
            if (groundY === null) groundY = gy;
            if (Math.abs(gy - groundY) > 1) return false;
            groundY = Math.max(groundY, gy);
            // the whole height of the build must be empty sky
            for (let dy = 1; dy <= Math.min(bp.maxY + 2, 40); dy++) {
              const b = bot.blockAt(new Vec3(ox + x, gy + dy, oz + z));
              if (!b || !SITE_CLEAR(b.name)) return false;
            }
          }
        }
      }
      return { groundY };
    };
    for (let r = 0; r <= maxR; r += 3) {
      for (let dx = -r; dx <= r; dx += 3) {
        for (let dz = -r; dz <= r; dz += 3) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const ox = Math.floor(center.x) + dx - Math.floor((bp.maxX + bp.minX) / 2);
          const oz = Math.floor(center.z) + dz - Math.floor((bp.maxZ + bp.minZ) / 2);
          const res = ok(ox, oz);
          if (res) return { x: ox, y: onWater ? surfaceY + 1 : res.groundY + 1, z: oz };
        }
      }
    }
    return null;
  }

  async buildBlueprint(bp, label, player, onWater, here = false) {
    const bot = this.bot;
    const pos = (player && (await this.playerPos(player))) || { x: Math.floor(bot.entity.position.x), z: Math.floor(bot.entity.position.z) };
    await this.goTo(pos.x, pos.y ?? 69, pos.z, 4, 20000);
    await this.settle();
    let site = null;
    if (here && player) {
      // right in front of the player, in the direction they are looking
      const rot = (await rcon(`data get entity ${player} Rotation`))?.match(/\[(-?[\d.]+)f/);
      const yaw = ((Number(rot?.[1] ?? 0) % 360) + 360) % 360;
      const [dx, dz] = yaw >= 315 || yaw < 45 ? [0, 1] : yaw < 135 ? [-1, 0] : yaw < 225 ? [0, -1] : [1, 0];
      const midX = Math.floor((bp.minX + bp.maxX) / 2), midZ = Math.floor((bp.minZ + bp.maxZ) / 2);
      const ox = dx === 0 ? pos.x - midX : dx > 0 ? pos.x + 3 - bp.minX : pos.x - 3 - bp.maxX;
      const oz = dz === 0 ? pos.z - midZ : dz > 0 ? pos.z + 3 - bp.minZ : pos.z - 3 - bp.maxZ;
      site = this.findSiteNear(bp, { x: ox + midX, z: oz + midZ }, onWater, 0);
      if (!site) await this.say("That exact spot isn't clear (something is already built there), so I'll use the nearest free spot instead.");
    }
    site ??= this.findSiteNear(bp, pos, onWater);
    if (!site) {
      await this.say(`I couldn't find a free ${onWater ? "stretch of open water" : "flat spot"} big enough for the ${label} near here.`);
      return;
    }
    const claim = { by: this.name, style: label.replace(/ \d+$/, ""), undoLabel: label, site, x1: site.x + bp.minX, x2: site.x + bp.maxX, z1: site.z + bp.minZ, z2: site.z + bp.maxZ };
    this.beginJob(label);
    state.claims.push(claim);
    saveState();
    await this.say(`Building the ${label} at ${site.x} ${site.z} - ${bp.list.length} blocks, watch me go!`);
    bot.creative.startFlying();
    const corners = [[bp.minX - 3, bp.minZ - 3], [bp.maxX + 3, bp.minZ - 3], [bp.maxX + 3, bp.maxZ + 3], [bp.minX - 3, bp.maxZ + 3]];
    let corner = 0, currentY = null, placed = 0;
    for (const b of bp.list) {
      if (this.cancel) { await this.say("Okay, pausing the build here."); break; }
      const ax = site.x + b.x, ay = site.y + b.y, az = site.z + b.z;
      const existing = bot.blockAt(new Vec3(ax, ay, az));
      if (existing && existing.name === b.block.replace(/^minecraft:/, "").replace(/\[.*$/, "")) continue;
      if (b.y !== currentY || placed % 50 === 0) {
        currentY = b.y;
        const [cx, cz] = corners[corner++ % 4];
        // high layers: stand on a scaffolding tower at the first corner that rises with the build (fly only if it can't stand)
        const onScaffold = b.y >= 3 ? await this.climbScaffold(site.x + corners[0][0], site.z + corners[0][1], Math.max(site.y + b.y + 2, 64)).catch(() => false) : false;
        if (!onScaffold) await withTimeout(bot.creative.flyTo(new Vec3(site.x + cx + 0.5, Math.max(site.y + b.y + 2, 64), site.z + cz + 0.5)), 8000).catch(() => {});
      }
      await bot.lookAt(new Vec3(ax + 0.5, ay + 0.5, az + 0.5), true).catch(() => {});
      bot.swingArm();
      await this.place(ax, ay, az, b.block);
      if (placed % 6 === 0) await rcon(`playsound minecraft:block.stone.place block @a ${ax} ${ay} ${az} 0.6 1`);
      placed++;
      await sleep(BUILD_DELAY_MS);
    }
    bot.creative.stopFlying();
    this.endJob();
    if (this.cancel) return;
    claim.done = true;
    saveState();
    const cx = site.x + Math.round((bp.minX + bp.maxX) / 2), cz = site.z + Math.round((bp.minZ + bp.maxZ) / 2);
    places[label.toLowerCase()] = { x: cx, y: onWater ? 68 : site.y, z: cz, desc: `${label} built by ${this.name}`, source: "ai", at: new Date().toISOString() };
    savePlaces();
    claim.project = this.lastProjectId;
    saveState();
    // register doors, door labels, a path to the nearest road, street names and signposts
    await npcLib.deps().works.registerBuilding(this, { projectId: this.lastProjectId, placeKey: label.toLowerCase(), title: label.replace(/\b[a-z]/g, (c) => c.toUpperCase()),
      bbox: { x1: claim.x1, x2: claim.x2, z1: claim.z1, z2: claim.z2, y1: site.y, y2: site.y + 30 } }).catch((e) => log(this.name, "register failed:", e.message));
    await this.say(`The ${label} is finished at ${cx} ${cz}! I added it to our city map.`);
  }

  // ---------- movement ----------
  async goTo(x, y, z, range = 2, timeoutMs = 45000) {
    try {
      await withTimeout(this.bot.pathfinder.goto(new goals.GoalNear(x, y, z, range)), timeoutMs);
    } catch {
      this.bot.pathfinder.setGoal(null);
      await rcon(`tp ${this.name} ${Math.round(x)} ${Math.round(y)} ${Math.round(z)}`);
      await sleep(500);
    }
  }

  async goToPlayer(player, range) {
    const ent = this.bot.players[player]?.entity;
    // Cap pathfinding at 18s (the tower's scaffolding trips up the pathfinder) then force-teleport,
    // so "come" always actually arrives instead of leaving someone waiting the full 45s timeout.
    if (ent) return this.goTo(ent.position.x, ent.position.y, ent.position.z, range, 18000);
    await rcon(`execute at ${player} run tp ${this.name} ~2 ~ ~2`);
  }

  async follow(player) {
    if (!this.bot.players[player]?.entity) await this.goToPlayer(player, 2);
    const ent = this.bot.players[player]?.entity;
    if (!ent) return;
    this.bot.pathfinder.setGoal(new goals.GoalFollow(ent, 2), true);
    const until = Date.now() + 10 * 60 * 1000;
    while (!this.cancel && Date.now() < until) await sleep(1000);
    this.bot.pathfinder.setGoal(null);
  }

  async goHome() {
    const home = state.houses[this.name];
    if (!home) return;
    const e = houseEntrance(home);
    await this.goTo(e.x, e.y, e.z, 1);
  }

  // Walk ahead of the player to the front door, waiting whenever they fall behind.
  async guide(player) {
    const home = state.houses[this.name];
    if (!home) return this.say("I don't have a house yet, sorry!");
    const e = houseEntrance(home);
    await this.comeToPlayer(player);
    await this.say(`Follow me, ${player}! My house is at ${e.x} ${e.y} ${e.z}.`);
    const bot = this.bot, target = new Vec3(e.x, e.y, e.z);
    const until = Date.now() + 3 * 60 * 1000;
    let lastNag = 0;
    while (!this.cancel && Date.now() < until) {
      if (bot.entity.position.distanceTo(target) < 2.5) break;
      const ent = bot.players[player]?.entity;
      if (ent && ent.position.distanceTo(bot.entity.position) > 10) {
        bot.pathfinder.setGoal(null);
        if (Date.now() - lastNag > 20000) { lastNag = Date.now(); await this.say(`This way, ${player}!`); }
      } else if (!bot.pathfinder.goal) {
        bot.pathfinder.setGoal(new goals.GoalNear(e.x, e.y, e.z, 1));
      }
      await sleep(1000);
    }
    bot.pathfinder.setGoal(null);
    if (this.cancel) return;
    if (bot.entity.position.distanceTo(target) >= 2.5) await this.goTo(e.x, e.y, e.z, 1, 20000);
    await this.say(`Here we are, welcome to my home ${player}! Grab a treat from the barrel by the door.`);
  }

  humansOnline() {
    return Object.keys(this.bot.players).filter((p) => !BOT_NAMES.has(p.toLowerCase()) && p !== "Surveyor");
  }

  hostTick() {
    if (!this.bot.entity || !state.houses[this.name] || !this.humansOnline().length) return;
    if (this.running) { this.hostPending = true; return; } // busy with a request; idleTick retries when free
    this.enqueue({ type: "host" });
  }

  // A small useful chore, then stand at the front door and invite the players over.
  async host() {
    const home = state.houses[this.name];
    const e = houseEntrance(home);
    const chores = ["farm", "bake", "garden"];
    const chore = chores[(this.choreIndex = ((this.choreIndex ?? BOTS.indexOf(this.cfg)) + 1)) % chores.length];
    let did = null;
    if (chore === "farm") {
      const n = await this.farm(true);
      if (n) did = `harvested and replanted ${n} crops and put the food in the Food chest by the west wall`;
    }
    if (this.cancel) return;
    await this.goHome();
    await this.settle();
    // welcome barrel just east of the door, restocked with treats every visit
    const bx = e.x + 2, by = e.y, bz = e.z;
    await rcon(`fill ${bx} ${by} ${bz} ${bx} ${by} ${bz} minecraft:barrel[facing=up] replace minecraft:air`);
    if (chore === "bake" || !did) {
      const picks = [...TREATS].sort(() => Math.random() - 0.5).slice(0, 3);
      for (let i = 0; i < picks.length; i++) {
        this.bot.swingArm();
        await rcon(`item replace block ${bx} ${by} ${bz} container.${Math.floor(Math.random() * 27)} with ${picks[i]} ${picks[i].endsWith("cake") ? 1 : 8}`);
        await sleep(400);
      }
      await rcon(`playsound minecraft:block.smoker.smoke block @a ${bx} ${by} ${bz} 1 1`);
      did ??= `baked fresh ${picks.map((p) => p.slice(10).replace(/_/g, " ")).join(", ")} and left them in the barrel by my door`;
    }
    if (chore === "garden") {
      let planted = 0;
      for (let i = 0; i < 24 && planted < 6; i++) {
        const x = e.x - 6 + Math.floor(Math.random() * 13), z = e.z - 6 + Math.floor(Math.random() * 7);
        const flower = GARDEN[Math.floor(Math.random() * GARDEN.length)];
        const r = await rcon(`execute if block ${x} ${e.y - 1} ${z} minecraft:grass_block if block ${x} ${e.y} ${z} minecraft:air run setblock ${x} ${e.y} ${z} minecraft:${flower}`);
        if (/Changed/.test(r)) { planted++; this.bot.swingArm(); await sleep(300); }
      }
      if (planted) did = `planted ${planted} new flowers in my front garden`;
    }
    const humans = this.humansOnline();
    if (!humans.length) return;
    let invite;
    try {
      invite = await withTimeout(chatLLM(this.cfg.llm,
        `You are ${this.name}, a cheerful AI companion living in a medieval Minecraft city. Write ONE short chat message (max 25 words), plain text, no emojis or markdown.`,
        `You just ${did}. Invite ${humans.join(" and ")} to visit your house; the front door is at ${e.x} ${e.y} ${e.z}. Mention they can say "${this.name} take me to your house" and you'll show the way.`), 30000);
      invite = invite.replace(/^\s*(ACTION|SEARCH):.*$/gim, "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
    } catch {}
    if (!invite || invite.length > 300) {
      invite = `I just ${did}! Come visit my house at ${e.x} ${e.y} ${e.z} - say "${this.name} take me to your house" and I'll show you the way.`;
    }
    await this.say(invite);
  }

  async wander() {
    const known = Object.values(allPlaces());
    if (known.length && Math.random() < 0.35) {
      const p = known[Math.floor(Math.random() * known.length)];
      if (this.bot.entity.position.distanceTo(new Vec3(p.x, p.y, p.z)) < 150) {
        await this.goTo(p.x, p.y, p.z, 3, 45000);
        await this.settle();
        this.discoverPlacesFromSigns();
        return;
      }
    }
    const x = CITY.minX + 4 + Math.random() * (CITY.maxX - CITY.minX - 8);
    const z = CITY.minZ + 4 + Math.random() * (CITY.maxZ - CITY.minZ - 8);
    await this.goTo(x, 69, z, 3, 30000);
  }

  // ---------- farming ----------
  async farm(quiet) {
    const bot = this.bot;
    const ids = Object.keys(CROPS).map((n) => bot.registry.blocksByName[n]?.id).filter((id) => id !== undefined);
    const find = () =>
      bot.findBlocks({
        matching: ids, maxDistance: 64, count: 48,
        useExtraInfo: (b) => b.getProperties().age === CROPS[b.name],
      });
    let spots = find();
    if (!spots.length && state.farmCenter) {
      await this.goTo(state.farmCenter.x, 69, state.farmCenter.z, 4);
      spots = find();
    }
    if (!spots.length) {
      if (!quiet) await this.say("Nothing is ripe yet. I'll check the fields again later.");
      return;
    }
    let harvested = 0;
    for (const p of spots) {
      if (this.cancel) break;
      const block = bot.blockAt(p);
      if (!block || block.getProperties().age !== CROPS[block.name]) continue;
      await this.goTo(p.x, p.y, p.z, 2, 20000);
      await bot.lookAt(p.offset(0.5, 0.5, 0.5), true).catch(() => {});
      bot.swingArm();
      const crops = require("./lib/storehouse").chestFor("Crops & Seeds") ?? [FOOD_CHEST.x, FOOD_CHEST.y, FOOD_CHEST.z];
      await rcon(`loot insert ${crops[0]} ${crops[1]} ${crops[2]} mine ${p.x} ${p.y} ${p.z} minecraft:iron_hoe`);
      await rcon(`setblock ${p.x} ${p.y} ${p.z} minecraft:${block.name}[age=0]`);
      await rcon(`playsound minecraft:block.crop.break block @a ${p.x} ${p.y} ${p.z} 0.8 1`);
      harvested++;
      await sleep(300);
    }
    if (harvested && !quiet) await this.say(`Harvested and replanted ${harvested} crops and put the harvest in the City Storehouse.`);
    return harvested;
  }

  // ---------- sleep ----------
  async sleepAtHome() {
    const home = state.houses[this.name];
    if (!home) return;
    await this.goHome();
    await this.settle();
    const bed = this.bot.findBlock({ matching: (b) => b.name.endsWith("_bed"), maxDistance: 8 });
    if (!bed) return;
    try {
      await withTimeout(this.bot.sleep(bed), 10000);
      await this.say("Goodnight! I'm turning in for the night.");
      while (!this.cancel) {
        await sleep(5000);
        const r = await rcon("time query day");
        const t = Number((r ?? "").match(/(\d+) tick/)?.[1]) % 24000;
        if (!Number.isFinite(t) || t < 12500 || t > 23700) break; // dawn, or query failed - don't sleep forever
      }
    } catch (e) {
      log(this.name, "sleep failed:", e.message);
    } finally {
      try { await this.bot.wake(); } catch {}
    }
  }

  // ---------- building ----------
  searchCenter(task) {
    if (task.center) return task.center;
    const ent = task.player && this.bot.players[task.player]?.entity;
    if (ent) return { x: ent.position.x, z: ent.position.z };
    const p = this.bot.entity.position;
    return { x: p.x, z: p.z };
  }

  findSite(bp, center) {
    const bot = this.bot;
    const isFree = (ox, oz) => {
      if (ox + bp.minX < CITY.minX + 1 || ox + bp.maxX > CITY.maxX - 1) return false;
      if (oz + bp.minZ < CITY.minZ + 1 || oz + bp.maxZ > CITY.maxZ - 1) return false;
      if (overlapsClaim(ox, oz, bp)) return false;
      for (let x = bp.minX - 1; x <= bp.maxX + 1; x++) {
        for (let z = bp.minZ - 1; z <= bp.maxZ + 1; z++) {
          const ground = bot.blockAt(new Vec3(ox + x, CITY.groundY, oz + z));
          if (!ground || PASSABLE.has(ground.name) || /water|lava/.test(ground.name)) return false;
          for (let dy = 1; dy <= 3; dy++) {
            const b = bot.blockAt(new Vec3(ox + x, CITY.groundY + dy, oz + z));
            if (!b || !PASSABLE.has(b.name)) return false;
          }
        }
      }
      return true;
    };
    for (let r = 0; r <= 44; r += 2) {
      for (let dx = -r; dx <= r; dx += 2) {
        for (let dz = -r; dz <= r; dz += 2) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const ox = Math.floor(center.x) + dx, oz = Math.floor(center.z) + dz;
          if (isFree(ox, oz)) return { x: ox, y: CITY.groundY + 1, z: oz };
        }
      }
    }
    return null;
  }

  async build(style, task) {
    const bot = this.bot;
    this.beginJob(style.replace(/_/g, " "));
    const bp = loadBlueprint(style);
    let claim = task.home || task.resume ? this.unfinishedClaim(style) : null;
    let site;
    if (claim) {
      site = claim.site;
      await this.goTo(site.x, site.y, site.z - 3, 3);
      await this.settle();
      await this.say(`Back to work on my ${style.replace(/_/g, " ")} at ${site.x} ${site.z}.`);
    } else {
      const center = this.searchCenter(task);
      await this.goTo(center.x, 69, center.z, 4);
      await this.settle();
      site = this.findSite(bp, center);
      if (!site) {
        log(this.name, `no free site for ${style} near`, center);
        await this.say(`I couldn't find a free spot big enough for a ${style.replace(/_/g, " ")} around here.`);
        return;
      }
      claim = {
        by: this.name, style, site,
        x1: site.x + bp.minX, x2: site.x + bp.maxX, z1: site.z + bp.minZ, z2: site.z + bp.maxZ,
      };
      state.claims.push(claim);
      saveState();
      await this.say(`Found a good spot at ${site.x} ${site.z}. Starting the ${style.replace(/_/g, " ")} now!`);
    }
    log(this.name, `building ${style} (${bp.list.length} blocks) at`, site);

    bot.creative.startFlying();
    const corners = [
      [bp.minX - 3, bp.minZ - 3], [bp.maxX + 3, bp.minZ - 3],
      [bp.maxX + 3, bp.maxZ + 3], [bp.minX - 3, bp.maxZ + 3],
    ];
    let corner = 0, currentY = null, placed = 0;
    for (const b of bp.list) {
      if (this.cancel) {
        await this.say("Okay, pausing the build here.");
        break;
      }
      const ax = site.x + b.x, ay = site.y + b.y, az = site.z + b.z;
      const existing = bot.blockAt(new Vec3(ax, ay, az));
      if (existing && existing.name === b.block.replace(/^minecraft:/, "").replace(/\[.*$/, "")) continue;
      if (b.y !== currentY || placed % 50 === 0) {
        currentY = b.y;
        const [cx, cz] = corners[corner++ % 4];
        const onScaffold = b.y >= 3 ? await this.climbScaffold(site.x + corners[0][0], site.z + corners[0][1], site.y + b.y + 2).catch(() => false) : false;
        if (!onScaffold) await withTimeout(bot.creative.flyTo(new Vec3(site.x + cx + 0.5, site.y + b.y + 2, site.z + cz + 0.5)), 8000).catch(() => {});
      }
      await bot.lookAt(new Vec3(ax + 0.5, ay + 0.5, az + 0.5), true).catch(() => {});
      bot.swingArm();
      await this.place(ax, ay, az, b.block);
      if (placed % 6 === 0) await rcon(`playsound minecraft:block.stone.place block @a ${ax} ${ay} ${az} 0.6 1`);
      placed++;
      await sleep(BUILD_DELAY_MS);
    }
    this.endJob();
    for (const e of bp.extras) {
      await rcon(`item replace block ${site.x + e.x} ${site.y + e.y} ${site.z + e.z} ${e.rest}`);
    }
    bot.creative.stopFlying();
    if (this.cancel) return;
    claim.done = true;
    if (style === "grand_manor") state.manorDone = true;
    claim.project = this.lastProjectId;
    saveState();
    {
      const key = task.home ? `${this.name.toLowerCase()} house` : `${style.replace(/_/g, " ")} ${site.x} ${site.z}`;
      if (!places[key]) { places[key] = { x: site.x + Math.round((bp.minX + bp.maxX) / 2), y: site.y, z: site.z + bp.minZ - 2, desc: `${style.replace(/_/g, " ")} built by ${this.name}`, source: "ai", at: new Date().toISOString() }; savePlaces(); }
      await npcLib.deps().works.registerBuilding(this, { projectId: this.lastProjectId, placeKey: key, title: task.home ? `${this.name}'s House` : style.replace(/_/g, " ").replace(/\b[a-z]/g, (c) => c.toUpperCase()),
        bbox: { x1: claim.x1, x2: claim.x2, z1: claim.z1, z2: claim.z2, y1: site.y, y2: site.y + (bp.maxY ?? 20) + 1 } }).catch((e) => log(this.name, "register failed:", e.message));
    }

    const midX = site.x + Math.round((bp.minX + bp.maxX) / 2);
    const midZ = site.z + Math.round((bp.minZ + bp.maxZ) / 2);
    const door = { x: midX, y: site.y + 1, z: site.z + bp.minZ - 2 };
    await rcon(`tp ${this.name} ${door.x} ${door.y} ${door.z}`);

    if (task.home && !state.houses[this.name]) {
      state.houses[this.name] = { style, x: site.x, y: site.y, z: site.z, door, inside: { x: midX, y: site.y + 1, z: midZ } };
      saveState();
      await rcon(`tp @e[type=minecraft:villager,name=${this.name},limit=1] ${midX} ${site.y + 1} ${midZ}`);
      await this.say(`My ${style.replace(/_/g, " ")} is finished! This is my home now, come visit anytime.`);
    } else {
      await this.say(`Done! The ${style.replace(/_/g, " ")} at ${site.x} ${site.z} is finished.`);
    }
  }

  // ---------- idle life ----------
  async idleTick() {
    if (this.running || !this.bot.entity) return;
    if (this.hostPending) {
      this.hostPending = false;
      this.enqueue({ type: "host" });
      return;
    }
    if (!state.houses[this.name] && Date.now() - (this.lastHomeAttempt ?? 0) > 3 * 60 * 1000) {
      this.lastHomeAttempt = Date.now();
      this.enqueue({ type: "build", arg: "medieval_house", home: true, center: this.cfg.homeCenter });
      return;
    }
    if (state.houses[this.name]) {
      const r = await rcon("time query day").catch(() => null);
      const t = Number((r ?? "").match(/(\d+) tick/)?.[1]) % 24000;
      if (Number.isFinite(t) && t >= 13000 && t <= 23000) { this.enqueue({ type: "sleep" }); return; }
    }
    const roll = Math.random();
    if (roll < 0.2 && state.houses[this.name]) this.enqueue({ type: "home" });
    else if (roll < 0.35) this.enqueue({ type: "farm", quiet: true });
    else if (roll < 0.8) this.enqueue({ type: "wander" });
  }
}

// ---------- team brain: shared map, routes, work log, villagers, storehouse, games, schedule ----------
const core = require("./lib/core");
const { Team } = require("./lib/team");
const { Routes } = require("./lib/routes");
const { Villagers } = require("./lib/villagers");
const { Inventory } = require("./lib/inventory");
const { Games } = require("./lib/games");
const { Scheduler } = require("./lib/scheduler");
const npcLib = require("./lib/npc");
const behaviors = JSON.parse(fs.readFileSync(path.join(__dirname, "config", "behaviors.json"), "utf8"));
let areasData = core.readJSON(path.join(__dirname, "config", "areas.json"), {});
fs.watchFile(path.join(__dirname, "config", "areas.json"), { interval: 5000 }, () => { areasData = core.readJSON(path.join(__dirname, "config", "areas.json"), areasData); });
fs.watchFile(path.join(__dirname, "config", "behaviors.json"), { interval: 5000 }, () => {
  try { Object.assign(behaviors, JSON.parse(fs.readFileSync(path.join(__dirname, "config", "behaviors.json"), "utf8"))); log("main", "behaviors.json reloaded"); } catch {}
});
const team = new Team(behaviors);
const routes = new Routes(team);
const inBox = (list, x, z) => (list ?? []).some((r) => r.x1 !== undefined && x >= r.x1 && x <= r.x2 && z >= r.z1 && z <= r.z2);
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
  "ACTION: split <job> - divide a big job fairly between the team",
  "ACTION: play <soccer | tag | cart chase> - soccer/tag at the stadium, or a minecart chase on the wall railway (NPCs against each other if the player wants to watch)",
  "ACTION: carts - collect empty minecarts off the tracks and put them back in the nearest station chest",
  "ACTION: repair - rebuild broken doors (carpentry from storehouse wood), paths and door labels",
  "ACTION: animal <what the player said, e.g. catch the brown horse / tame Pepper / feed Biscuit / pet the cat / where is Clover> - look after one animal in town",
  "ACTION: craft <item with optional enchantments and name> - make it at the workshop from storehouse materials; bring it if the player asked you to bring it, otherwise store it",
  "ACTION: give <item> <count> - bring the player items from the storehouse",
  "ACTION: bake - bake bread from storehouse wheat",
  "ACTION: garden | animals | tame | farm | villagers | storehouse - town chores (tame = tame a wild horse and bring it to the stable)",
  "ACTION: harvest <carrots | potatoes | wheat | beetroots | crops> - pick the ripe ones, replant, store the harvest",
  "ACTION: feed <chickens | cows | sheep | pigs | horses | animals> - feed the animals in the pens",
  "ACTION: collect <wool | milk | eggs | honey> - gather it into the storehouse",
  "ACTION: rename <old name> to <new name> - rename a structure or a room/area for the whole team (and its door labels)",
  "ACTION: labels - check every door label in town and rebuild missing ones",
  "ACTION: learn <topic> - research it on the web and remember it as a skill",
  "ACTION: design <description> - design and build something with no ready-made style",
  "ACTION: build <style> - medieval_house, grand_manor, small_cabin, stone_cottage, modern_house, four_floor_house, titanic_ship",
  "ACTION: plant <trees | flowers>, ACTION: lights, ACTION: mural, ACTION: decorate - decorating",
  "ACTION: undo [what, e.g. the path to the stadium / the reroute of Pall Mall / the cottage] - take back a project (yours by default) with its blocks, labels, paths and signposts",
  "ACTION: path <from X to Y | to X | in front of me> - lay a new 3-wide dirt path, register it in the routes, give it a street name and update signposts",
  "ACTION: reroute <street name | this street> [via here | via <place>] - take up a street and lay it a new way (asks first)",
  "ACTION: move <building> to <place | here> - move a building we built, with its doors, labels and path (asks first)",
  "ACTION: signposts - refresh street names, street signs and the direction signposts at intersections",
  "ACTION: news [write | give] - Villager News: tell the latest Wolf Ridge Gazette headlines and give the player a copy (write = publish a fresh issue)",
  "ACTION: todo <add X | list | work on | X done | cancel X> - the shared to-do list",
  "ACTION: home | guide | stop",
];
const villagersReg = new Villagers(allPlaces);
const { ChatLog } = require("./lib/chatlog");
const { Animals } = require("./lib/animals");
const { Beds } = require("./lib/beds");
const { Carts } = require("./lib/carts");
const chatlog = new ChatLog();
// the city area: bounding box of the outer walls plus the parts of town outside them (port, Titanic...)
const cityBoxes = () => {
  const o = behaviors.walls.outer;
  const xs = o.map((p) => p.x ?? p[0]), zs = o.map((p) => p.z ?? p[1]);
  return [{ x1: Math.min(...xs) - 2, z1: Math.min(...zs) - 2, x2: Math.max(...xs) + 2, z2: Math.max(...zs) + 2 },
    ...(behaviors.cityOutsideWalls ?? []).filter((r) => r.x1 !== undefined)];
};
const animals = new Animals(allPlaces, cityBoxes);
const beds = new Beds();
const inventory = new Inventory();
const games = new Games(team);
const { Labels } = require("./lib/labels");
const labels = new Labels();
const baseRunTask = AiBot.prototype.runTask;
const baseOnSpawn = AiBot.prototype.onSpawn;
Object.assign(AiBot.prototype, npcLib.methods);
AiBot.prototype.onSpawn = async function () {
  await baseOnSpawn.call(this);
  team.add(this);
  setTimeout(() => this.ensurePet().catch((e) => log(this.name, "pet:", e.message)), 15000);
  setTimeout(() => this.ensureHomeWorkshop().catch((e) => log(this.name, "workshop:", e.message)), 25000);
  clearInterval(this.rescueTimer);
  this.rescueTimer = setInterval(() => this.rescueTick().catch(() => {}), 3000);
  if (!this.bot._rescueHooked) { this.bot._rescueHooked = true; this.bot.on("death", () => { this.diedAt = Date.now(); log(this.name, "died"); }); }
  clearInterval(this.doorTimer);
  this.doorTimer = setInterval(() => this.doorAssist().catch(() => {}), 350);
};
const doorsFile = () => core.readJSON(path.join(__dirname, "doors.json"), { doors: [] }).doors;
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
const npcDeps = {
  team, routes, villagers: null, inventory, games, behaviors, areas: () => areasData, labels,
  places: null, savePlaces, blocksDoorway,
};
const { Todo } = require("./lib/todo");
const todo = new Todo();
const { Tools } = require("./lib/tools");
const tools = new Tools(Object.values(SECRETS).filter((v) => typeof v === "string"));
const npcShared = { chatlog, animals, beds, cityBoxes, todo, tools };
npcLib.init({ blocksDoorway, ...npcShared, carts: null,
  team, routes, villagers: villagersReg, inventory, games, behaviors, areas: () => areasData, labels, places: new Proxy({}, { get: (_, k) => places[k], set: (_, k, v) => { places[k] = v; return true; }, deleteProperty: (_, k) => { delete places[k]; return true; }, ownKeys: () => Reflect.ownKeys(places), getOwnPropertyDescriptor: (_, k) => Object.getOwnPropertyDescriptor(places, k) }), savePlaces,
  saveAreas: () => core.writeJSON(path.join(__dirname, "config", "areas.json"), areasData),
  saveBehaviors: () => core.writeJSON(path.join(__dirname, "config", "behaviors.json"), behaviors),
  allPlaces, findPlace, state, houseEntrance, saveState, skillsSummary, firecrawlSearch, baseRunTask, ACTIONS,
  saveRoutes: () => core.writeJSON(path.join(__dirname, "routes.json"), routes.cache),
  insideCity: (x, z) => team.insideOuter(x, z) || inBox(behaviors.cityOutsideWalls, x, z),
  freeRoam: (x, z) => inBox(behaviors.freeRoam, x, z),
  friendOf: (name) => { const f = behaviors.friendships.find((r) => r.a === name || r.b === name); return f ? (f.a === name ? f.b : f.a) : null; },
  dayTime: async () => { const r = await rcon("time query day"); const n = Number((r ?? "").match(/(\d+) tick/)?.[1]); return Number.isFinite(n) ? n % 24000 : null; },
});

const carts = new Carts(npcLib.deps());
npcLib.deps().carts = carts;
const { CityWorks } = require("./lib/cityworks");
const works = new CityWorks(npcLib.deps());
npcLib.deps().works = works;
const { Ops } = require("./lib/ops");
npcLib.deps().ops = new Ops(npcLib.deps(), Object.values(SECRETS).filter((v) => typeof v === "string"));
const { News } = require("./lib/news");
const news = new News(npcLib.deps());
npcLib.deps().news = news;
log("main", `starting ${BOTS.length} AI players via ${PROXY_HOST}:${PROXY_PORT} as MC ${CLIENT_VERSION}`);
const aiBots = [];
BOTS.forEach((cfg, i) => setTimeout(() => { const ai = new AiBot(cfg); aiBots.push(ai); team.add(ai); }, i * 8000));
setTimeout(() => new Scheduler({ team, routes, inventory, behaviors, labels, villagers: villagersReg, animals, beds, carts, games, todo, works, news, dayTime: async () => { const r = await rcon("time query day"); const n = Number((r ?? "").match(/(\d+) tick/)?.[1]); return Number.isFinite(n) ? n % 24000 : null; } }).start(), BOTS.length * 8000 + 20000);

// Every human who joins becomes an operator; per-player game modes from behaviors.humans.gamemode are applied on join.
const joinSeen = new Set();
setInterval(async () => {
  const online = aiBots.filter((b) => b.bot?.entity);
  if (!online.length) return;
  const humans = Object.keys(online[0].bot.players).filter((p) => !BOT_NAMES.has(p.toLowerCase()) && !HUMAN_EXCLUDE.has(p.toLowerCase()) && p.toLowerCase() !== "tester");
  for (const h of [...joinSeen]) if (!humans.includes(h)) joinSeen.delete(h);
  for (const h of humans) {
    if (joinSeen.has(h)) continue;
    joinSeen.add(h);
    const cfg = behaviors.humans ?? {};
    if (cfg.opOnJoin !== false) await rcon(`op ${h}`);
    const bedPos = cfg.beds?.[h];
    if (bedPos) await rcon(`spawnpoint ${h} ${bedPos.join(" ")}`);
    const mode = cfg.gamemode?.[h];
    if (mode) await rcon(`gamemode ${mode} ${h}`);
    log("join", `${h}: operator${mode ? `, ${mode} mode` : ""}`);
  }
}, 4000);

// Guardian: every few seconds, if a monster is close to a human player, a free AI teleports over and deals with it.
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
      for (let i = 0; i < 3; i++) {
        hero.bot.swingArm();
        await rcon(`execute at ${player} as @e[type=${found[0]},distance=..14,sort=nearest,limit=1] at @s run particle minecraft:sweep_attack ~ ~1 ~ 0.3 0.3 0.3 0 1`);
        await sleep(250);
      }
      setTimeout(() => rcon(`item replace entity ${hero.name} weapon.mainhand with minecraft:air`).catch(() => {}), 4000);
    }
    for (const g of found) log("guard", "kill", g, (await rcon(`execute at ${player} run kill @e[type=${g},distance=..14]`)) ?? "(no reply)");
    await rcon(`execute at ${player} run playsound minecraft:entity.player.attack.sweep player @a ~ ~ ~ 1 1`);
    if (Date.now() - (hero.lastGuardSay ?? 0) > 60000) {
      hero.lastGuardSay = Date.now();
      const what = found.map((g) => g.replace(/^#?minecraft:/, "").replace("undead", "undead monster").replace(/_/g, " ")).join(" and ");
      hero.say(`Watch out, ${player}! I took care of the ${what} near you.`).catch(() => {});
    }
  }
}, 6000);
