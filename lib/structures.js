// Structure atlas + safe structure placer.
// Atlas (structures.json): every village, outpost, dungeon, temple... we know about outside the city - where it is, what
// a trip there is worth (loot, trades, resources, dangers), whether it is worth a rail line from the nearest station,
// and who has already been there. It is in every NPC's context and backs the "structures" action, so the NPCs (and the
// cartographer villagers' compass trades) always know where the adventures are.
// Placer: /place structure puts a structure on a chunk without looking at the land, so parts of it can float over
// slopes, ravines or water. placeSafely() checks the site first, snapshots the area, places, diffs the area to find the
// new blocks and props up every floating column down to the ground. analyzeFloating() does the same check on a
// structure that is already there (without a snapshot it guesses "built" blocks by block type).
const path = require("path");
const { Vec3 } = require("vec3");
const { log, rcon, readJSON, writeJSON } = require("./core");

const ATLAS_PATH = path.join(__dirname, "..", "structures.json");
const mtimeOf = (p) => { try { return require("fs").statSync(p).mtimeMs; } catch { return 0; } };
const TOWN = { x: -30, z: 90 };

// What a visit is worth, by structure id. First match wins. value 1-5; danger 0-5.
const TYPES = [
  [/(^|:)mansion$/, { kind: "woodland mansion", value: 5, danger: 5, gets: "totems, allays, secret rooms", idea: "a full expedition" }],
  [/fortified/, { kind: "walled town", value: 5, danger: 1, gets: "many villagers to trade with (armorer, librarian books, cartographer maps), blacksmith and house chests, hay and crops, iron golems on guard", idea: "a trading stop on a rail line; a second town to link with Wolf Ridge" }],
  [/village|town|hamlet/, { kind: "village", value: 4, danger: 1, gets: "villager trades (emeralds, enchanted books, gear), house chests, crops, hay bales, beds, bells", idea: "a train station makes it a regular trading stop" }],
  [/ancient_city/, { kind: "ancient city (deep dark)", value: 5, danger: 5, gets: "enchanted golden apples, Swift Sneak books, echo shards and recovery compass, diamond gear, sculk", idea: "go quiet, bring wool to block sculk sensors - the Warden can't be fought" }],
  [/trial_chambers/, { kind: "trial chambers", value: 5, danger: 4, gets: "trial keys and vaults (heavy core for a mace, enchanted gear, diamonds, golden apples), wind charges from breezes, copper and tuff", idea: "worth a rail spur - vaults reset per player, so everyone can loot them" }],
  [/monument/, { kind: "ocean monument", value: 4, danger: 4, gets: "8 gold blocks, sponges, prismarine and sea lanterns, elder guardian drops", idea: "bring water breathing and depth strider; sponges dry out the pool area" }],
  [/manor|citadel|barracks|mansion/, { kind: "illager fortress", value: 4, danger: 4, gets: "totems of undying, crossbows, ominous banners, loot rooms, allays", idea: "a raid for the whole team - bring shields and golden apples" }],
  [/outpost|illager|pillager/, { kind: "pillager outpost", value: 3, danger: 3, gets: "crossbows, ominous bottles/banners, dark oak, allay cages, arrows", idea: "clear it before it sends patrols; the tower is a good lookout" }],
  [/mineshaft/, { kind: "abandoned mineshaft", value: 3, danger: 2, gets: "rails and chest minecarts (enchanted books, name tags, golden apples), exposed ores, cave spiders", idea: "the rails and minecarts are free track for our railway" }],
  [/catacomb|crypt|dungeon|monster_room|mausoleum|graveyard/, { kind: "dungeon / crypt", value: 3, danger: 3, gets: "mob spawners (XP farm!), bones, saddles, name tags, loot chests", idea: "turn the spawner into an XP farm" }],
  [/mage/, { kind: "mage tower", value: 3, danger: 2, gets: "enchanted books, potions, lapis, bookshelves", idea: "a good enchanting outpost" }],
  [/ocean|tidal|joshie|wreck|ruin_warm|ocean_ruin/, { kind: "ocean site", value: 3, danger: 2, gets: "fishermen trades, boats, buried treasure maps, heart of the sea, prismarine", idea: "a harbor stop by boat" }],
  [/desert_pyramid|jungle_temple|temple|pyramid/, { kind: "temple", value: 4, danger: 2, gets: "gold, diamonds, emeralds, enchanted books, archaeology", idea: "watch for the TNT and arrow traps" }],
];
const infoFor = (id) => TYPES.find(([re]) => re.test(id))?.[1] ?? { kind: "ruin", value: 2, danger: 1, gets: "a few loot chests", idea: "worth a look on the way" };

// Blocks that are part of the land, not of a structure. Anything else is treated as "built" when there is no snapshot.
const NATURAL = /^(air|cave_air|void_air|water|lava|bubble_column|stone|granite|diorite|andesite|deepslate|tuff|calcite|dripstone_block|pointed_dripstone|smooth_basalt|basalt|blackstone|bedrock|dirt|coarse_dirt|rooted_dirt|podzol|mycelium|grass_block|mud|clay|sand|red_sand|suspicious_sand|suspicious_gravel|gravel|sandstone|red_sandstone|snow|snow_block|powder_snow|ice|packed_ice|blue_ice|moss_block|moss_carpet|pale_moss_block|pale_moss_carpet|pale_hanging_moss|amethyst_block|budding_amethyst|.*_ore|raw_.*_block|.*terracotta|.*_leaves|.*_log|.*_wood|mangrove_roots|muddy_mangrove_roots|mangrove_propagule|hanging_roots|.*_sapling|short_grass|tall_grass|fern|large_fern|.*grass|bush|firefly_bush|leaf_litter|wildflowers|.*_tulip|dandelion|poppy|blue_orchid|allium|azure_bluet|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony|pink_petals|torchflower|pitcher_plant|open_eyeblossom|closed_eyeblossom|cactus_flower|dead_bush|sweet_berry_bush|sugar_cane|bamboo|cactus|pumpkin|melon|vine|glow_lichen|cave_vines|cave_vines_plant|weeping_vines.*|twisting_vines.*|spore_blossom|big_dripleaf.*|small_dripleaf|azalea|flowering_azalea|.*_mushroom|mushroom_stem|.*_mushroom_block|lily_pad|seagrass|tall_seagrass|kelp|kelp_plant|sea_pickle|.*coral.*|sculk.*|cobweb|obsidian|magma_block)$/;
// Hanging decoration never counts as a floating part (lanterns under eaves, banners, chains...).
// Roof pieces (stairs/slabs/trapdoors) hanging over air are eaves and awnings, not a floating structure.
const DECOR = /(lantern|chain|torch|banner|sign|button|lever|bell|cobweb|carpet|vine|candle|head|skull|item_frame|tripwire|rail|_stairs|_slab|trapdoor|fence|_pane|iron_bars|leaves|cocoa)$/;
const isAir = (n) => /^(air|cave_air|void_air)$/.test(n);

class Structures {
  constructor(placesFn = () => ({})) {
    this.placesFn = placesFn;
    this.load();
  }
  // tools/structures.js (and people) edit structures.json while the bots run - reload when the file changed on disk
  load() { this.data = readJSON(ATLAS_PATH, { structures: [] }); this.mtime = mtimeOf(ATLAS_PATH); }
  save() { writeJSON(ATLAS_PATH, this.data); this.mtime = mtimeOf(ATLAS_PATH); }
  all() { if (mtimeOf(ATLAS_PATH) !== this.mtime) this.load(); return this.data.structures; }
  info(s) { return infoFor(s.id); }

  add({ id, x, y = null, z, name = null, source = "located", by = null, notes = null }) {
    const near = this.all().find((s) => s.id === id && Math.abs(s.x - x) + Math.abs(s.z - z) < 96);
    if (near) return near;
    const i = infoFor(id);
    const s = { key: `${id}@${x},${z}`, id, name: name ?? `${i.kind} ${this.bearing(x, z)}`, x, y, z, source, found: new Date().toISOString(), foundBy: by, visited: [], notes: notes ? [notes] : [] };
    this.all().push(s);
    this.save();
    log("atlas", `added ${s.name} (${id}) at ${x} ${z}`);
    return s;
  }
  bearing(x, z) {
    const dx = x - TOWN.x, dz = z - TOWN.z, d = Math.round(Math.hypot(dx, dz));
    const dirs = ["east", "south-east", "south", "south-west", "west", "north-west", "north", "north-east"];
    const dir = dirs[Math.round(((Math.atan2(dz, dx) * 180 / Math.PI) + 360) % 360 / 45) % 8];
    return `${d} blocks ${dir} of town`;
  }
  // Nearest station of the wall railway, for the rail-line idea.
  nearestStation(x, z) {
    const places = this.placesFn();
    let best = null;
    for (const [name, p] of Object.entries(places)) {
      if (!/station/.test(name) || p?.x == null) continue;
      const d = Math.round(Math.hypot(p.x - x, p.z - z));
      if (!best || d < best.d) best = { name, d };
    }
    return best;
  }
  railIdea(s) {
    const i = infoFor(s.id), st = this.nearestStation(s.x, s.z);
    if (!st) return i.idea;
    const worth = i.value >= 4 && st.d <= 1200 ? `worth a rail line from ${st.name} (${st.d} blocks of track)` : `${st.d} blocks from ${st.name} - a road or boat trip first`;
    return `${worth}; ${i.idea}`;
  }
  line(s) {
    const i = infoFor(s.id);
    const v = s.visited.length ? `visited by ${[...new Set(s.visited.map((x) => x.by))].join(", ")}` : "not visited yet";
    return `${s.name} [${s.id}] at ${s.x} ${s.z} (${this.bearing(s.x, s.z)}), ${v}. Danger ${i.danger}/5. What we'd get: ${i.gets}. Idea: ${this.railIdea(s)}.`;
  }
  // Short text for LLM context: the best adventures first (value, then unvisited, then nearest).
  describe(limit = 8) {
    const list = [...this.all()].sort((a, b) => infoFor(b.id).value - infoFor(a.id).value || a.visited.length - b.visited.length
      || Math.hypot(a.x - TOWN.x, a.z - TOWN.z) - Math.hypot(b.x - TOWN.x, b.z - TOWN.z));
    if (!list.length) return "";
    return `Structure atlas (${list.length} known places outside the city; say ACTION: structures list for all):\n${list.slice(0, limit).map((s) => `- ${this.line(s)}`).join("\n")}`;
  }
  near(x, z, r = 64) { return this.all().filter((s) => Math.hypot(s.x - x, s.z - z) <= r); }
  // name -> place entry, so goto/lead can walk to a structure by name
  asPlaces() {
    const out = {};
    for (const s of this.all()) out[s.name.toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim()] = { x: s.x, y: s.y ?? 70, z: s.z, desc: `${infoFor(s.id).kind} (${s.id})`, kind: "structure" };
    return out;
  }
  find(q) {
    const w = String(q ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length > 2);
    if (!w.length) return null;
    const scored = this.all().map((s) => [s, w.filter((x) => `${s.name} ${s.id} ${infoFor(s.id).kind}`.toLowerCase().includes(x)).length]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]);
    return scored[0]?.[0] ?? null;
  }

  // Mark visits: anyone (player or NPC) within 48 blocks of a known structure.
  async checkVisits() {
    const list = await rcon("list");
    const names = (list?.split(":")[1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const hits = [];
    for (const n of names) {
      const r = await rcon(`data get entity ${n} Pos`);
      const m = r?.match(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/);
      if (!m) continue;
      const x = +m[1], z = +m[3];
      for (const s of this.near(x, z, 48)) {
        const last = s.visited.filter((v) => v.by === n).at(-1);
        if (last && Date.now() - Date.parse(last.at) < 6 * 3600e3) continue;
        s.visited.push({ by: n, at: new Date().toISOString() });
        if (s.visited.length > 30) s.visited = s.visited.slice(-30);
        hits.push({ who: n, s });
      }
    }
    if (hits.length) { this.save(); for (const h of hits) log("atlas", `${h.who} visited ${h.s.name}`); }
    return hits;
  }
  // Ask the server where the nearest structures of each kind are and add the new ones (cheap, runs every few hours).
  async discover(ids = ["#minecraft:village", "minecraft:pillager_outpost", "minecraft:trial_chambers", "minecraft:monument", "minecraft:ancient_city",
    "minecraft:mineshaft", "minecraft:desert_pyramid", "minecraft:jungle_pyramid", "minecraft:mansion", "terralith:fortified_village",
    "#towns_and_towers:town", "nova_structures:illager_manor", "nova_structures:lone_citadel", "nova_structures:catacomb", "joshie:village_ocean"], maxDist = 3000) {
    let added = 0;
    for (const id of ids) {
      const r = await rcon(`execute positioned ${TOWN.x} 70 ${TOWN.z} run locate structure ${id}`);
      const m = r?.match(/\(([a-z0-9_:]+)\) is at \[(-?\d+), [^,]+, (-?\d+)\]|nearest ([a-z0-9_:]+) is at \[(-?\d+), [^,]+, (-?\d+)\]/);
      if (!m) continue;
      const [sid, x, z] = m[1] ? [m[1], +m[2], +m[3]] : [m[4], +m[5], +m[6]];
      if (Math.hypot(x - TOWN.x, z - TOWN.z) > maxDist) continue;       // a trip of 20,000 blocks is not an adventure, it is a move
      const before = this.all().length;
      this.add({ id: sid, x, z, source: "located", by: "cartographers" });
      if (this.all().length > before) added++;
    }
    return added;
  }
  // Compass trades: a lodestone-tracker compass points at x z even without a lodestone.
  compassItem(s) {
    // custom_name is an SNBT text component, never a JSON string (that shows up in game with its braces and quotes)
    const name = `{text:"Compass: ${s.name.replace(/["\\]/g, "")}",color:"gold",italic:0b}`;
    return `{id:"minecraft:compass",count:1,components:{"minecraft:lodestone_tracker":{target:{pos:[I;${s.x},${s.y ?? 70},${s.z}],dimension:"minecraft:overworld"},tracked:0b},"minecraft:custom_name":${name}}}`;
  }
}

// ---- surveying and placing (need a mineflayer bot whose chunks cover the area) ----

const nameAt = (bot, x, y, z) => { const b = bot.blockAt(new Vec3(x, y, z)); return b ? b.name : null; };
// Highest non-air, non-plant block (the ground or a water surface).
function surfaceY(bot, x, z, top = 319) {
  for (let y = top; y > -64; y--) {
    const n = nameAt(bot, x, y, z);
    if (n && !isAir(n) && !/leaves|_log|grass$|fern|flower|bush|vine|snow$|sapling|carpet/.test(n)) return { y, n };
  }
  return { y: -64, n: "void" };
}
// Is the site land (or water, for ocean structures) and flat enough? Samples a grid of +-r.
function siteCheck(bot, x, z, { r = 32, water = false, maxSpread = 10 } = {}) {
  const hs = [];
  let wet = 0, n = 0;
  for (let dx = -r; dx <= r; dx += 8) for (let dz = -r; dz <= r; dz += 8) {
    const s = surfaceY(bot, x + dx, z + dz);
    n++;
    if (/water|ice|kelp|seagrass/.test(s.n)) wet++; else hs.push(s.y);
  }
  const wetFrac = wet / n, spread = hs.length ? Math.max(...hs) - Math.min(...hs) : 0;
  const ok = water ? wetFrac >= 0.8 : wetFrac <= 0.15 && spread <= maxSpread;
  return { ok, wetFrac: +wetFrac.toFixed(2), spread, y: hs.length ? Math.round(hs.reduce((a, b) => a + b, 0) / hs.length) : 62 };
}
// Snapshot of block names in a box (only what the diff needs).
function snapshot(bot, box) {
  const snap = new Map();
  for (let x = box.x1; x <= box.x2; x++) for (let z = box.z1; z <= box.z2; z++) for (let y = box.y1; y <= box.y2; y++) {
    const n = nameAt(bot, x, y, z);
    if (n && !isAir(n)) snap.set(`${x},${y},${z}`, n);
  }
  return snap;
}
// Floating parts: columns whose lowest structure block hangs over air with natural ground below, and whose neighbours
// hang at the same height (a roof eave has a wall going down next to it, a floating floor does not).
function analyzeFloating(bot, box, before = null) {
  const built = (x, y, z, n) => {
    if (!n || isAir(n)) return false;
    if (before) return before.get(`${x},${y},${z}`) !== n;
    return !NATURAL.test(n);
  };
  const low = new Map();
  for (let x = box.x1; x <= box.x2; x++) for (let z = box.z1; z <= box.z2; z++) {
    let lowest = null, naturalAbove = false;
    for (let y = box.y2; y >= box.y1; y--) {
      const n = nameAt(bot, x, y, z);
      if (!n || isAir(n)) continue;
      if (built(x, y, z, n)) { if (!naturalAbove) lowest = { y, n }; }
      else if (!/leaves|_log/.test(n)) { if (lowest) break; naturalAbove = true; }
    }
    if (lowest) low.set(`${x},${z}`, lowest);
  }
  const floating = [];
  for (const [k, { y, n }] of low) {
    if (DECOR.test(n)) continue;
    const [x, z] = k.split(",").map(Number);
    let g = y - 1, below;
    for (; g > box.y1 - 40; g--) { below = nameAt(bot, x, g, z); if (below && !isAir(below)) break; }
    const gap = y - g - 1;
    if (gap < 1 || !below || /water|lava/.test(below)) continue;
    // all 8 neighbours: a corner eave only touches the wall post diagonally
    const nb = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]].map(([a, b]) => low.get(`${x + a},${z + b}`)).filter(Boolean);
    if (nb.some((o) => o.y <= y - 2)) continue;          // eave / overhang next to a wall
    floating.push({ x, z, y, ground: g, gap, block: n });
  }
  return floating;
}
function supportFor(block, gap = 1) {
  if (/path|grass|farmland|dirt|mud|hay/.test(block)) return "dirt";
  if (gap > 6) return Math.random() < 0.25 ? "andesite" : "stone";     // a tall base reads as a rock the building sits on
  if (/sand/.test(block)) return "sandstone";
  if (/deepslate|blackstone/.test(block)) return "cobbled_deepslate";
  return Math.random() < 0.3 ? "mossy_cobblestone" : "cobblestone";
}
// Fill each floating column from the ground up to just under the structure. A piece hanging more than maxGap blocks
// up is a stray bit (a lone bridge rim, a leftover boulder block) - a 100-block pillar would look worse, so it is removed.
async function propUp(floating, { maxGap = 40 } = {}) {
  let filled = 0;
  const removed = [];
  for (const f of floating) {
    if (f.gap > maxGap) { await rcon(`setblock ${f.x} ${f.y} ${f.z} minecraft:air`); removed.push(f); continue; }
    await rcon(`fill ${f.x} ${f.ground + 1} ${f.z} ${f.x} ${f.y - 1} ${f.z} minecraft:${supportFor(f.block, f.gap)} replace #minecraft:replaceable`);
    filled++;
  }
  return { filled, removed, skipped: removed };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function loadArea(bot, who, x, z) {
  await rcon(`tp ${who} ${x} 200 ${z}`);
  await sleep(3000);
  await bot.waitForChunksToLoad().catch(() => {});
  await sleep(1500);
}
// Place a structure without floating parts. Moves to a better spot within `search` blocks if the site is bad.
async function placeSafely(bot, who, id, x, z, { r = 64, water = false, search = 160, underground = false } = {}) {
  let site = { x, z };
  if (!underground) {
    await loadArea(bot, who, x, z);
    let chk = siteCheck(bot, x, z, { water });
    for (let ring = 32; !chk.ok && ring <= search; ring += 32) {
      for (let a = 0; a < 360 && !chk.ok; a += 45) {
        const cx = Math.round(x + ring * Math.cos(a * Math.PI / 180)), cz = Math.round(z + ring * Math.sin(a * Math.PI / 180));
        if (Math.abs(cx - x) > 60 || Math.abs(cz - z) > 60) await loadArea(bot, who, cx, cz);
        const c = siteCheck(bot, cx, cz, { water });
        if (c.ok) { site = { x: cx, z: cz }; chk = c; }
      }
    }
    if (!chk.ok) return { ok: false, reason: `no ${water ? "open water" : "flat dry land"} within ${search} blocks (wet ${chk.wetFrac}, spread ${chk.spread})` };
    site.y = chk.y;
  }
  await loadArea(bot, who, site.x, site.z);
  const box = { x1: site.x - r, x2: site.x + r, z1: site.z - r, z2: site.z + r, y1: underground ? -64 : (site.y ?? 62) - 24, y2: underground ? 60 : (site.y ?? 62) + 64 };
  const before = underground ? null : snapshot(bot, box);
  await rcon(`forceload add ${box.x1} ${box.z1} ${box.x2} ${box.z2}`);
  const res = await rcon(`place structure ${id} ${site.x} ${site.y ?? 70} ${site.z}`);
  await rcon(`forceload remove ${box.x1} ${box.z1} ${box.x2} ${box.z2}`);
  if (!/Generated/.test(res ?? "")) return { ok: false, reason: res?.trim() || "no answer", site };
  if (underground) return { ok: true, site, floating: 0, filled: 0 };
  await sleep(4000);
  const floating = analyzeFloating(bot, box, before);
  let cur = floating, filled = 0, removed = 0;
  for (let pass = 0; pass < 4 && cur.length; pass++) {
    const fix = await propUp(cur);
    filled += fix.filled; removed += fix.removed.length;
    await sleep(6000);                       // the bot's view of the world lags the server by a few seconds
    cur = analyzeFloating(bot, box, before);
  }
  return { ok: true, site, floating: floating.length, filled, removed, left: cur.length };
}

module.exports = { Structures, TYPES, infoFor, NATURAL, surfaceY, siteCheck, snapshot, analyzeFloating, propUp, placeSafely, loadArea };
