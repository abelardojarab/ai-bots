// Construction & Decorative Building Subsystem
// Handles blueprint loading, site searching, procedural design, house building, murals, planting, and lighting.
const fs = require("fs");
const doorRules = require("./doorrules");
const fixtures = require("./fixtures");
const { railColumns } = require("./railings");
const path = require("path");
const { Vec3 } = require("vec3");
const { goals } = require("mineflayer-pathfinder");
const { log, sleep, withTimeout, rcon, chatLLM } = require("./core");
const { shipOffsets } = require("../ship");
const { getContext } = require("./context");
const floorplan = require("./floorplan");
const { tidyDesign } = require("./designrules");
const { designStyle } = require("./citystyle");
const { PASSABLE, SITE_CLEAR, OPEN_GROUND } = require("./ground");
const { plotSize, spotIn, isFixed } = require("./landoffice");
const { parseCoordinates } = require("./places");
const { pointInPolygon } = require("./team");
const { refuse } = require("./npc/speech");

const BLUEPRINT_DIR = "/blueprints";
const BUILD_DELAY_MS = 55;
// a builder farther than this (blocks) from a new flight's bottom only
// logs it
const CLIMB_NEAR = 32;
const { machineLabel, namesMachine } = require("./automation");
const STYLES = ["medieval_house", "grand_manor", "small_cabin", "stone_cottage", "modern_house", "four_floor_house", "titanic_ship"];
const CITY = { minX: -69, maxX: 43, minZ: -7, maxZ: 59, groundY: 68 };

// builds that need no land
const ON_WATER = new RegExp("\\b(boat|ship|liner|pier|dock|raft|float\\w*"
  + "|(on|in|over) the (water|sea|ocean|lake))\\b", "i");
// how far from its spot a build that belongs there (isFixed) may stand, how
// far from a spot the request names, and how far from the player one asked
// for "here"
const AT_FIXED = 12, AT_SPOT = 48, NEAR_PLAYER = 24;

// blueprints/imported: structures from schematics (vanilla village templates, Planet Minecraft, the kids' iPad app)
const IMPORTED_DIR = path.join(__dirname, "..", "blueprints", "imported");
function importedStyles() {
  try { return fs.readdirSync(IMPORTED_DIR).filter((f) => f.endsWith(".mcfunction")).map((f) => f.slice(0, -11)); } catch { return []; }
}
// "plains small house 1", "a taiga house" -> the best matching imported blueprint name
function matchImported(text) {
  const words = String(text ?? "").toLowerCase().replace(/[^a-z0-9 _]/g, " ").split(/[\s_]+/).filter((w) => w.length > 1 && !/^(a|an|the|build|me|please|village|style|one|house)$/.test(w));
  const all = importedStyles();
  const exact = all.find((n) => n === String(text ?? "").trim().toLowerCase().replace(/\s+/g, "_"));
  if (exact) return exact;
  let best = null, score = 0;
  for (const n of all) {
    const parts = n.split("_");
    const s = words.filter((w) => parts.includes(w) || parts.includes(w.replace(/s$/, ""))).length;
    if (s > score || (s === score && s > 0 && /house/.test(n) && !/house/.test(best ?? ""))) { best = n; score = s; }
  }
  return score ? best : null;
}

// Returns the names of all ready-made builds.
const readyStyles = () => [...STYLES, ...importedStyles()];

// Returns the blueprint a build task means: arg when it is a ready one;
// else null when text names a machine (lib/automation.js), as no
// blueprint is one and a shared word like "farm" would pick a village's;
// else the imported one that matches arg and text best; else
// "medieval_house".
function buildStyle(arg, text) {
  if (readyStyles().includes(arg)) return arg;
  if (namesMachine(text)) return null;
  return matchImported(`${arg ?? ""} ${text ?? ""}`) ?? "medieval_house";
}

// the phrase after a word that says where a build goes, up to the next
// clause, preposition or the end
const PLACE_PHRASE = new RegExp("\\b(?:at|near|by|next\\s+to)\\s+(?:the\\s+)?"
  + "(.+?)(?=\\s+(?:with|and|for|in|on|at|near|by|next\\s+to)\\b|[,.;!?]|$)",
  "gi");

// Returns text as lower-case words between single spaces, without a
// leading "the".
const normal = (text) => String(text ?? "").toLowerCase()
  .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim()
  .replace(/^the /, "");

// Returns { x, z } for the spot what names, or null: plain coordinates at
// the end of what (parseCoordinates), else a phrase after "at", "near",
// "by" or "next to" that is exactly a place's name or alias in ctx. Never a
// fuzzy match: an ordinary description of a build must not be tied to a
// place by the words it happens to share.
function findSpot(ctx, what) {
  const coords = parseCoordinates(what);
  if (coords) return { x: coords.x, z: coords.z };
  return namedPlace(ctx, what);
}

// Returns { x, z } for the first phrase of text after "at", "near", "by" or
// "next to" that is exactly the name or an alias of a place in ctx with
// coordinates; null when none is.
function namedPlace(ctx, text) {
  const entries = Object.entries(ctx?.places?.all?.() ?? {});
  for (const match of String(text ?? "").matchAll(PLACE_PHRASE)) {
    const name = normal(match[1]);
    if (!name) continue;
    const hit = entries.find(([key, place]) => normal(key) === name
      || (place?.aliases ?? []).some((alias) => normal(alias) === name));
    const place = hit?.[1];
    if (Number.isFinite(place?.x) && Number.isFinite(place?.z)) {
      return { x: place.x, z: place.z };
    }
  }
  return null;
}

// the coordinates a request ends in, with the "at"/"near" before them
const COORDS_TAIL = new RegExp("(?:^|[\\s,]+)(?:(?:at|near|by|next\\s+to)\\s+)?"
  + "-?\\d+(?:[\\s,]+-?\\d+)+[\\s,.!?]*$", "i");

// Returns the name of what text asks for: after a leading "please
// build/construct/make/create/design" and "the", "a" or "an" ("a compact
// brick shop"), the first four words. What says where the build goes is
// left out: coordinates at the end ("at -45 202") and, from its start on,
// a PLACE_PHRASE that is a place ctx knows ("by the old mill"). Wrapping
// brackets, quotes and stray punctuation go too. A design goes on the map
// under this name, not the design model's. Returns "" when the request
// names nothing but where the build goes.
function nameOf(text, ctx) {
  let what = String(text ?? "").trim()
    .replace(/^[\s"'`([{]+|[\s"'`)\]}.!?]+$/g, "").replace(/[()]/g, " ")
    .replace(/^(?:please\s+)?(?:build|construct|make|create|design)\s+/i, "")
    .replace(/^(?:the|a|an)\s+/i, "");
  if (parseCoordinates(what)) {
    what = what.replace(COORDS_TAIL, "");
  }
  for (const match of what.matchAll(PLACE_PHRASE)) {
    if (!namedPlace(ctx, match[0])) continue;
    what = what.slice(0, match.index);
    break;
  }
  what = what.replace(/[^\p{L}\p{N}]+$|^[^\p{L}\p{N}]+/gu, "");
  if (!/\p{L}/u.test(what)) return "";
  return what.split(/\s+/).slice(0, 4).join(" ");
}

function loadBlueprint(name) {
  const own = path.join(BLUEPRINT_DIR, "houses", `${name}.mcfunction`);
  const text = fs.readFileSync(fs.existsSync(own) ? own : path.join(IMPORTED_DIR, `${name}.mcfunction`), "utf8");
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


function overlapsClaim(ox, oz, bp) {
  const a = { x1: ox + bp.minX - 2, x2: ox + bp.maxX + 2, z1: oz + bp.minZ - 2, z2: oz + bp.maxZ + 2 };
  return (getContext(this).state?.claims || []).some((c) => a.x1 <= c.x2 && a.x2 >= c.x1 && a.z1 <= c.z2 && a.z2 >= c.z1);
}



class Construction {
  // Gets the builder within reach of layer layerY of a build the way a
  // player would: up the scaffolding tower at scaffold ([x, z] from the
  // site) to feetY for layers 3 and up and on water sites, or for lower
  // layers a walk on the ground to corner ([x, z] from the site). When
  // that one attempt fails (the tower cannot stand or would block a door,
  // the walk is blocked or times out) it hops to the ground near corner;
  // it never flies. Errors and timeouts of the moves are caught, not
  // thrown. Returns "scaffold", "walked", or otherwise "hopped", even if
  // the hop failed.
  async reachBuildSpot(site, scaffold, corner, layerY, feetY,
    onWater = false) {
    const [cornerX, cornerZ] = corner;
    if (layerY >= 3 || onWater) {
      const [scaffoldX, scaffoldZ] = scaffold;
      const up = await this.climbScaffold(site.x + scaffoldX,
        site.z + scaffoldZ, feetY).catch(() => false);
      if (up) return "scaffold";
    } else {
      const ground = { x: site.x + cornerX + 0.5, y: site.y,
        z: site.z + cornerZ + 0.5 };
      const walked = await this.tryGoto(ground, 3, 15000).catch(() => false);
      if (walked) return "walked";
    }
    await this.hopToGround(site.x + cornerX, site.z + cornerZ)
      .catch(() => {});
    return "hopped";
  }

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
        // which side is outside: the one with open sky two steps out (flowers never go inside the house)
        const sky = (k) => { for (let dy = 2; dy <= 10; dy++) { const a = bot.blockAt(new Vec3(p.x + d[0] * k * 2, p.y + dy, p.z + d[1] * k * 2)); if (a && !PASSABLE.has(a.name)) return false; } return true; };
        const outSides = [1, -1].filter((k) => sky(k) && !sky(-k));
        for (const out of outSides) {
          const outDir = out === 1 ? facing : OPPOSITE[facing];
          for (const side of [1, -1]) {
            // two blocks to the side of the doorway, never in its walking line or on a path
            const x = p.x + perp[0] * side * 2 + d[0] * out, z = p.z + perp[1] * side * 2 + d[1] * out;
            if (bot.blockAt(new Vec3(x, p.y - 1, z))?.name === "dirt_path") continue;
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
    if (!ent) {
      return refuse(this, "Come stand by the wall you want and ask again - "
        + "I need to see where you mean.");
    }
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
    if (!best) {
      return refuse(this, "I can't find a solid wall close enough here.");
    }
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
    if (!placed) {
      return refuse(this, "Couldn't find open wall space there, sorry.");
    }
    await this.say(`Mural's up, ${placed} pieces! It's the closest thing to `
      + "real art vanilla blocks can do.");
  }


  async plant(player, what) {
    const pos = await this.playerPos(player);
    if (!pos) return refuse(this, `I can't find you, ${player}.`);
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
    const plants = trees ? "trees" : "flowers";
    if (!done) {
      return refuse(this,
        `I couldn't find open grass here to plant ${plants} on.`);
    }
    await this.say(`Planted ${done} ${plants} around you!`);
  }

  // ---------- coming, teleporting, places ----------

  async lightUp(player) {
    const pos = await this.playerPos(player);
    if (!pos) return refuse(this, `I can't find you, ${player}.`);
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


  // Reserves a plot at the mayor's land office for what, of wanted.want to
  // wanted.least blocks a side (plotSize()): at the spot what names, else
  // near the player, else near this bot. A request that names a spot gets
  // no plot farther off it than AT_FIXED (stairs and the like, isFixed) or
  // AT_SPOT, and is refused instead; with here, one within NEAR_PLAYER comes
  // first. Goes to land that no bot can see. Returns the plot, or null when
  // there is no office. Says so and throws when none is free.
  async plotFor(what, wanted, player, here = false) {
    const ctx = getContext(this);
    const { land, behaviors } = ctx ?? {};
    if (!land) return null;
    const spot = spotIn(what) ?? findSpot(ctx, what);
    const from = spot || (player && await this.playerPos(player))
      || this.bot.entity.position;
    // what belongs at its spot (stairs, a bridge) keeps the tight radius
    const radius = spot ? (isFixed(what) ? AT_FIXED : AT_SPOT)
      : here ? NEAR_PLAYER : Infinity;
    const request = { by: this.name, what, ...wanted,
      near: { x: Math.floor(from.x), z: Math.floor(from.z) }, radius };
    const look = async () => {
      let { plot, unseen } = await land.reserve(request);
      for (const { x1, x2, z1, z2 } of unseen) {
        if (plot) break;
        await this.goSee({ x: Math.round((x1 + x2) / 2), y: 69,
          z: Math.round((z1 + z2) / 2) });
        ({ plot } = await land.reserve(request));
      }
      return plot;
    };
    let plot = await look();
    if (!plot && !spot && here) {
      await this.say("There is no free spot right here, so I'll use the "
        + "nearest one.");
      request.radius = Infinity;
      plot = await look();
    }
    const mayor = behaviors.roles.mayor;
    if (plot) {
      await this.say(`${mayor}'s land office gave me the ${plot.size}x`
        + `${plot.size} plot at ${plot.x1} ${plot.z1} for ${what}.`,
      { routine: true });
      return plot;
    }
    if (spot) {
      // no plot near the spot: building elsewhere would be elsewhere
      await this.say(`${mayor}'s land office has no free plot within `
        + `${request.radius} blocks of ${spot.x} ${spot.z} for ${what}.`);
      throw new Error(`no free plot within ${request.radius} blocks of `
        + `${spot.x} ${spot.z} for ${what}`);
    }
    await this.say(`${mayor}'s land office has no free plot of `
      + `${wanted.least}x${wanted.least} or more for ${what}`
      + ".");
    this.askForLand(what);
    throw new Error(`no free site for ${what}`);
  }

  async designBuild(description, player, here = false) {
    const desc = String(description ?? "").slice(0, 200);
    if (!desc) return refuse(this, "What should I design?");
    // a request that only says where ("at -45 202") names nothing to build
    const name = nameOf(desc, getContext(this));
    if (!name) {
      return refuse(this, "What should I build at that spot? Tell me what "
        + "to build there, not only where.");
    }
    const plot = ON_WATER.test(desc) ? null
      : await this.plotFor(desc, plotSize(desc), player, here);
    try {
      await this.designOn(plot, desc, player, here, name);
    } finally {
      // in case no build took its place
      if (plot) getContext(this).land.release(plot);
    }
  }

  // Designs desc to fit plot (null: any size, the site is looked for
  // afterwards) and builds it under the name the request asks for
  // (nameOf()); the design model's own plan.name is not read.
  async designOn(plot, desc, player, here,
    name = nameOf(desc, getContext(this))) {
    const most = plot ? plot.size - 1 : 40;
    await this.say(`Ooh, a ${desc}! Let me sketch a plan first...`);
    const label = machineLabel(name, desc);
    const system =
      "You are a Minecraft architect. Output ONLY one JSON object, no prose, no code fences. Schema: " +
      '{"name": string, "onWater": boolean, "parts": [{"from": [x,y,z], "to": [x,y,z], "block": "minecraft:id", "hollow": boolean}]}. ' +
      `Coordinates are relative: x and z from 0 to ${most}, y from 0 ` +
      "(the first layer above the ground, or above the water when " +
      "onWater) up to 40; " +
      (plot ? "The build stands on land, so onWater is false, and it must " +
        "fit the x and z limits: choose a design that looks good at that " +
        "size. " : "") +
      "onWater designs (boats, piers) may use y down to -6 for the hull. Later parts overwrite earlier ones: place big volumes first, then carve " +
      "interiors and doorways with minecraft:air parts, then details (windows, doors, stairs, lights). At most 150 parts. " +
      "Use only real vanilla block ids with optional states, e.g. minecraft:stone_bricks, minecraft:oak_stairs[facing=north], minecraft:glass_pane, " +
      "minecraft:lantern, minecraft:white_concrete. Never use tnt, lava, fire, water, command blocks, spawners or portals. " +
      "Make it well-proportioned and recognizable, with an entrance and lights. " +
      "STAIRS between floors: a straight flight 2 wide of minecraft:<wood>_stairs[facing=<direction you walk up>], each step 1 up and 1 forward, " +
      "one step per block of height (a 5-high storey = 5 steps); carve an air hole in the floor above over the WHOLE flight so every step has 3 air blocks above it, " +
      "and leave a 2x2 air landing at the top and bottom; never put furniture, walls or the upper floor over a step. " +
      "Everything stands on the ground or on another part of the build: no floating pieces, and a walkway, ramp or stair more than 3 blocks up " +
      "has a solid underside or pillars down to the ground, at least every 4 blocks. " +
      "Any stair, ramp, balcony or walkway with a drop of 2 or more beside it has a railing 2 fences high on every open side, " +
      "climbing with the steps so there is no gap between them; lanterns go on top of the railing, never in it. " +
      "A fenced pen or field has one or two fence gates, each to a path, " +
      "and nothing beside the fence inside. " +
      "Workstations stand indoors on a solid floor, " +
      "never in or beside water, and never right before or behind a door. " +
      "Steps are stairs or slabs, never dirt." +
      designStyle(getContext(this)?.behaviors?.cityStyle, desc);
    // the shared skill library's notes on this kind of build (relevantSkills was never defined: every design failed)
    const lib = this.ctx?.skills?.();
    const skills = lib ? lib.relevant(desc) : "";
    // what the players built lately (lib/playerbuilds.js)
    const taste = this.ctx?.playerBuilds?.taste(desc) ?? "";
    const known = skills ? `\n\nWhat you know:\n${skills}` : "";
    const request = `Design: ${desc}${known}${taste}`;
    let { plan, bp } = await this.sketch(system, request);
    const tooLarge = () => plot && Math.max(bp.maxX - bp.minX,
      bp.maxZ - bp.minZ) > most;
    if (tooLarge()) {
      ({ plan, bp } = await this.sketch(system, `${request}\n\nYour last `
        + `design was ${bp.maxX - bp.minX + 1} by ${bp.maxZ - bp.minZ + 1} `
        + `blocks. The plot is ${plot.size} by ${plot.size}: make it fit.`));
    }
    if (tooLarge()) {
      await this.say("My design came out larger than its plot, sorry.");
      throw new Error("the design is larger than its plot");
    }
    await this.buildBlueprint(bp, label, player, !plot && !!plan.onWater,
      here, plot);
  }

  // Asks the design model for request. Returns its plan and the blueprint
  // of it; says so and throws when it cannot be built.
  async sketch(system, request) {
    let plan;
    try {
      const raw = await chatLLM(this.cfg.llm, system, request,
        { maxTokens: 6000, timeoutMs: 300000 });
      plan = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    } catch (e) {
      log(this.name, "design plan failed:", e.message);
      await this.say("My plan came out scrambled, sorry. Try describing it a bit differently?");
      // throw, so the work record (and a to-do behind it) says failed instead of done
      throw new Error(`design plan failed: ${e.message}`);
    }
    const bp = this.planToBlueprint(plan);
    if (!bp) {
      await this.say("That plan didn't use real blocks I can place. Try again with a simpler description?");
      throw new Error("design plan used no placeable blocks");
    }
    return { plan, bp };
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
    // the classic mistake: the floor above laid over the stair flight. Carve the head room above every step.
    const carved = floorplan.fixStairHeadroom(cells);
    if (carved) log(this.name, `design: cleared ${carved} blocks above stair steps so the stairs are walkable`);
    // rules a usable design keeps (lib/designrules.js)
    const tidy = tidyDesign(cells);
    if (Object.values(tidy).some(Boolean)) {
      log(this.name, `design rules: ${JSON.stringify(tidy)}`);
    }
    if (!plan.onWater) {
      const g = floorplan.groundDesign(cells);
      if (g.lowered || g.dropped || g.filled) log(this.name, `design: lowered ${g.lowered}, dropped ${g.dropped} floating blocks, filled ${g.filled} under raised parts`);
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
    await this.buildBlueprint(bp, `titanic model ${(getContext(this).state?.claims || []).filter((c) => c.style === "titanic model").length + 1}`, task.player, true);
  }

  // Find a free footprint near a point: dry flat ground (land) or open sea (water), away from other claims.
  findSiteNear(bp, center, onWater, maxR = 90) {
    const bot = this.bot;
    const surfaceY = onWater ? 62 : null;
    const { walls, land } = getContext(this).behaviors;
    const insideWalls = (x, z) =>
      pointInPolygon(x + 0.5, z + 0.5, walls.outer);
    const named = (x, z, name) => land.city.some((area) => x >= area.x1
      && x <= area.x2 && z >= area.z1 && z <= area.z2
      && area.ground?.includes(name));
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
            // only open ground or the harbor deck - never roofs, roads, floors
            // or anything someone built. Inside the walls polished andesite
            // is the streets, so it is only open ground out at the harbor.
            // A block a city area names as ground wins over both rules.
            const top = bot.blockAt(new Vec3(ox + x, gy, oz + z)).name;
            const street = top === "polished_andesite"
              && insideWalls(ox + x, oz + z);
            if ((!OPEN_GROUND.has(top) || street)
              && !named(ox + x, oz + z, top)) return false;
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

  // Walks to spot, as near as it can, and waits until it sees the land.
  async goSee(spot) {
    await this.walkRoute(spot).catch((error) =>
      log(this.name, "walk to the plot failed:", error.message));
    await this.settle();
  }

  // Goes to plot. Returns the site on it for bp, in its middle.
  async siteOn(plot, bp) {
    await this.goSee({ x: plot.x1 - 1, y: plot.y, z: plot.z1 - 1 });
    const middle = (from, low, high) =>
      from - low + Math.floor((plot.size - (high - low + 1)) / 2);
    return { x: middle(plot.x1, bp.minX, bp.maxX), y: plot.y,
      z: middle(plot.z1, bp.minZ, bp.maxZ) };
  }

  // Finds a site for bp near the player, or near this bot. Says so and
  // throws when there is none.
  async findOwnSite(bp, label, player, onWater, here) {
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
      throw new Error(`no free site for ${label}`);
    }
    return site;
  }

  // Builds bp on plot (plotFor()), or on a site of its own when that is
  // null.
  async buildBlueprint(bp, label, player, onWater, here = false,
    plot = null) {
    const bot = this.bot;
    let site = plot ? await this.siteOn(plot, bp)
      : await this.findOwnSite(bp, label, player, onWater, here);
    // a design's bottom layer is its floor: lay it in the ground layer, so the doorway is level with the ground outside
    // (one layer up, every entrance was a step or two above the street)
    if (bp.name === "design" && !onWater) site = { ...site, y: site.y - 1 };
    const claim = { by: this.name, style: label.replace(/ \d+$/, ""), undoLabel: label, site, x1: site.x + bp.minX, x2: site.x + bp.maxX, z1: site.z + bp.minZ, z2: site.z + bp.maxZ };
    this.beginJob(label);
    (getContext(this).state?.claims || []).push(claim);
    getContext(this).saveState?.();
    if (plot) getContext(this).land.release(plot);
    await this.say(`Building the ${label} at ${site.x} ${site.z} - ${bp.list.length} blocks, watch me go!`);
    // the site may be a block higher on one side: fill the ground under the bottom layer, so no part of it floats
    if (!onWater) {
      const base = new Map();
      for (const b of bp.list) if (b.y === bp.minY && !base.has(`${b.x},${b.z}`)) base.set(`${b.x},${b.z}`, b);
      const fill = [];
      for (const b of base.values()) {
        for (let y = site.y + b.y - 1; y >= site.y + b.y - 4; y--) {
          const here = bot.blockAt(new Vec3(site.x + b.x, y, site.z + b.z));
          if (!here || !SITE_CLEAR(here.name)) break;
          fill.push({ x: b.x, y: y - site.y, z: b.z, block: floorplan.foundationBlock(b.block) });
        }
      }
      if (fill.length) { log(this.name, `${label}: filling ${fill.length} blocks of foundation under it`); bp = { ...bp, list: [...fill, ...bp.list] }; }
    }
    const corners = [[bp.minX - 3, bp.minZ - 3], [bp.maxX + 3, bp.minZ - 3], [bp.maxX + 3, bp.maxZ + 3], [bp.minX - 3, bp.maxZ + 3]];
    let corner = 0, currentY = null, placed = 0;
    this.building = true;
    for (const b of bp.list) {
      if (await this.nightRest()) currentY = null;
      if (this.cancel) { await this.say("Okay, pausing the build here."); break; }
      const ax = site.x + b.x, ay = site.y + b.y, az = site.z + b.z;
      const existing = bot.blockAt(new Vec3(ax, ay, az));
      if (existing && existing.name === b.block.replace(/^minecraft:/, "").replace(/\[.*$/, "")) continue;
      if (b.y !== currentY || placed % 50 === 0) {
        currentY = b.y;
        const feetY = Math.max(site.y + b.y + 2, 64);
        await this.reachBuildSpot(site, corners[0], corners[corner++ % 4],
          b.y, feetY, onWater);
      }
      await bot.lookAt(new Vec3(ax + 0.5, ay + 0.5, az + 0.5), true).catch(() => {});
      bot.swingArm();
      await this.place(ax, ay, az, b.block);
      if (placed % 6 === 0) await rcon(`playsound minecraft:block.stone.place block @a ${ax} ${ay} ${az} 0.6 1`);
      placed++;
      await sleep(BUILD_DELAY_MS);
    }
    this.endJob();
    if (this.cancel) return;
    claim.done = true;
    getContext(this).saveState?.();
    const cx = site.x + Math.round((bp.minX + bp.maxX) / 2), cz = site.z + Math.round((bp.minZ + bp.maxZ) / 2);
    const { places } = getContext(this).places;
    const name = label.toLowerCase();
    // a place that has the name already keeps it
    const key = places[name] ? `${name} ${cx} ${cz}` : name;
    places[key] = {
      x: cx, y: onWater ? 68 : site.y, z: cz, source: "ai",
      desc: `${label} built by ${this.name}`, at: new Date().toISOString(),
    };
    getContext(this).savePlaces?.();
    claim.project = this.lastProjectId;
    getContext(this).saveState?.();
    if (!onWater) await this.finishEntrance({ x1: claim.x1, x2: claim.x2, z1: claim.z1, z2: claim.z2, y1: site.y + bp.minY, y2: site.y + bp.maxY }, label).catch((e) => log(this.name, "entrance failed:", e.message));
    // register doors, door labels, a path to the nearest road, street names and signposts
    await getContext(this).works.registerBuilding(this, {
      projectId: this.lastProjectId, placeKey: key,
      title: label.replace(/\b[a-z]/g, (letter) => letter.toUpperCase()),
      bbox: { x1: claim.x1, x2: claim.x2, z1: claim.z1, z2: claim.z2, y1: site.y, y2: site.y + 30 } }).catch((e) => log(this.name, "register failed:", e.message));
    await this.checkStairs(bp, site, label)
      .catch((error) => log(this.name, "stair check failed:",
        error.message));
    await this.say(`The ${label} is finished at ${cx} ${cz}! I added it to our city map.`);
  }



  // A finished build needs a way in that people and NPCs can use: a door in the lowest opening of its outer wall (a wide
  // opening is narrowed to a double door), steps down to the ground in front of it, and lanterns inside. Builds with no
  // enclosed room (a stair, a pillar) are left alone. Only air is ever replaced, except inside the opening it narrows.
  async finishEntrance(bbox, label) {
    const bot = this.bot;
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    const open = (b) => !!b && SITE_CLEAR(b.name);
    const solid = (b) => !!b && !SITE_CLEAR(b.name) && !/_door$|lantern|torch|sign|banner|carpet|pressure_plate/.test(b.name);
    const set = (x, y, z, block, keep = true) => rcon(`setblock ${x} ${y} ${z} ${block}${keep ? " keep" : ""}`);
    const out = { door: null, steps: 0, lanterns: 0 };
    const kept = [];
    const top = Math.min(bbox.y2 ?? bbox.y1 + 30, bbox.y1 + 30);
    // rooms: interior cells with a floor under them, a ceiling over them and a wall on all four sides (the street under a
    // raised stair has a floor and a ceiling too, and once got a door and a wall)
    const walled = (x, y, z) => [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dz]) => {
      for (let k = 1; x + dx * k >= bbox.x1 && x + dx * k <= bbox.x2 && z + dz * k >= bbox.z1 && z + dz * k <= bbox.z2; k++) {
        if (solid(at(x + dx * k, y, z + dz * k)) || solid(at(x + dx * k, y + 1, z + dz * k))) return true;
      }
      return false;
    });
    const rooms = [];
    for (let x = bbox.x1 + 1; x < bbox.x2; x++) for (let z = bbox.z1 + 1; z < bbox.z2; z++) for (let y = bbox.y1; y <= top; y++) {
      if (!open(at(x, y, z)) || !open(at(x, y + 1, z)) || !solid(at(x, y - 1, z))) continue;
      let roof = false;
      for (let dy = 2; dy <= 12 && !roof; dy++) roof = solid(at(x, y + dy, z));
      if (roof && walled(x, y, z)) rooms.push({ x, y, z });
    }
    if (rooms.length < 4) return out;
    // the doors it already has, or the lowest opening in the outer wall that leads into a room
    const doors = [];
    for (let x = bbox.x1; x <= bbox.x2; x++) for (let z = bbox.z1; z <= bbox.z2; z++) for (let y = bbox.y1; y <= top; y++) {
      const b = at(x, y, z);
      if (b && /_door$/.test(b.name) && b.name !== "iron_door" && b.getProperties().half === "lower") doors.push({ x, y, z, facing: b.getProperties().facing });
    }
    const FACE = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
    const sideOf = (x, z) => (z === bbox.z1 ? "north" : z === bbox.z2 ? "south" : x === bbox.x1 ? "west" : x === bbox.x2 ? "east" : null);
    if (!doors.length) {
      const openings = [];
      for (let x = bbox.x1; x <= bbox.x2; x++) for (let z = bbox.z1; z <= bbox.z2; z++) {
        const side = sideOf(x, z);
        if (!side || ((x === bbox.x1 || x === bbox.x2) && (z === bbox.z1 || z === bbox.z2))) continue;   // corners
        const [dx, dz] = FACE[side];
        for (let y = bbox.y1; y <= top; y++) {
          if (!open(at(x, y, z)) || !open(at(x, y + 1, z)) || !solid(at(x, y - 1, z))) continue;
          if (!open(at(x - dx, y, z - dz)) && !open(at(x - dx, y + 1, z - dz))) continue;   // must lead inside
          openings.push({ x, y, z, side });
          break;
        }
      }
      if (!openings.length) return out;
      const y = Math.min(...openings.map((o) => o.y));
      const low = openings.filter((o) => o.y === y);
      const side = low[0].side, [dx, dz] = FACE[side];
      // the run of opening cells along that wall, then the middle one or two get the door
      const cells = low.filter((o) => o.side === side).sort((a, b) => a.x - b.x || a.z - b.z);
      // contiguous runs along the wall; the widest is the entrance (a lone gap elsewhere is a window or a drain)
      const runs = [];
      for (const o of cells) { const r = runs.at(-1); if (r && Math.abs(r.at(-1).x - o.x) + Math.abs(r.at(-1).z - o.z) === 1) r.push(o); else runs.push([o]); }
      const run = runs.sort((a, b) => b.length - a.length)[0];
      const mid = Math.floor((run.length - 1) / 2);
      const doorCells = run.length >= 2 ? [run[mid], run[mid + 1]] : [run[0]];
      // wall block: the wall next to the opening
      const along = dx === 0 ? [1, 0] : [0, 1];
      let wall = null;
      for (let k = 1; k <= 4 && !wall; k++) {
        const b = at(run[0].x - along[0] * k, y, run[0].z - along[1] * k);
        if (solid(b)) wall = `minecraft:${b.name}`;
      }
      wall ??= "minecraft:stone_bricks";
      for (const o of run) {
        const isDoor = doorCells.includes(o);
        // narrow a wide or tall opening to the door: wall above the door and in the cells beside it
        for (let yy = isDoor ? y + 2 : y; yy <= y + 5; yy++) {
          if (!open(at(o.x, yy, o.z))) break;
          await set(o.x, yy, o.z, wall);
        }
      }
      // doors face in and swing into the room; a double door's halves swing apart (lib/doorrules.js)
      const facing = doorRules.inward(side);
      for (const [i, o] of doorCells.entries()) {
        const h = doorRules.hingeFor(facing, o, doorCells[1 - i] ?? null, along);
        await set(o.x, y, o.z, `minecraft:spruce_door[facing=${facing},half=lower,hinge=${h}]`, false);
        await set(o.x, y + 1, o.z, `minecraft:spruce_door[facing=${facing},half=upper,hinge=${h}]`, false);
        doors.push({ x: o.x, y, z: o.z, facing: side });
      }
      out.door = { x: doorCells[0].x, y, z: doorCells[0].z, facing: side };
    }
    // steps from the door down to the ground outside
    const steps = new Map();
    let fenceBlock = "oak_fence";
    for (const d of doors) {
      const side = sideOf(d.x, d.z) ?? d.facing;
      const f = FACE[side];
      if (!f) continue;
      let ground = null;
      for (let y = d.y - 1; y >= d.y - 8; y--) if (solid(at(d.x + f[0], y, d.z + f[1]))) { ground = y; break; }
      if (ground === null) continue;
      const rise = d.y - 1 - ground;
      const floorBlock = at(d.x, d.y - 1, d.z)?.name ?? "stone_bricks";
      const stair = /^(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry)_planks$/.test(floorBlock) ? floorBlock.replace("_planks", "_stairs") : "stone_brick_stairs";
      const back = Object.entries(FACE).find(([, v]) => v[0] === -f[0] && v[1] === -f[1])[0];
      for (let k = 1; k <= rise; k++) {
        const x = d.x + f[0] * k, z = d.z + f[1] * k, y = d.y - k;
        await set(x, y, z, `minecraft:${stair}[facing=${back}]`);
        kept.push({ x, y, z, block: `minecraft:${stair}[facing=${back}]`, what: `${label} steps` });
        for (let yy = y - 1; yy > ground && open(at(x, yy, z)); yy--) await set(x, yy, z, floorplan.foundationBlock(stair));
        steps.set(`${x},${z}`, y);
        fenceBlock = /^(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry)_stairs$/.test(stair) ? stair.replace("_stairs", "_fence") : "stone_brick_wall";
        out.steps++;
      }
    }
    // the flights get the town's railing where they have a drop of 2 or more beside them (lib/railings.js); the building
    // and the doorways count as high ground, so the rail never closes the way in
    const inside = (x, z) => x >= bbox.x1 && x <= bbox.x2 && z >= bbox.z1 && z <= bbox.z2;
    const groundBelow = (x, z, from) => { for (let y = from; y > from - 12; y--) if (solid(at(x, y, z))) return y; return from - 12; };
    const topStep = Math.max(0, ...steps.values());
    for (const c of railColumns(steps, (x, z) => (inside(x, z) ? topStep + 99 : groundBelow(x, z, topStep)))) {
      if (c.base !== null && open(at(c.x, c.base, c.z))) {
        const base = "minecraft:stone_bricks";
        await set(c.x, c.base, c.z, base);
        kept.push({ x: c.x, y: c.base, z: c.z, block: base,
          what: `${label} railing base` });
      }
      for (let y = c.from; y <= c.to; y++) { await set(c.x, y, c.z, `minecraft:${fenceBlock}`); kept.push({ x: c.x, y, z: c.z, block: `minecraft:${fenceBlock}`, what: `${label} railing` }); }
    }
    // lanterns inside, against a wall, about 5 apart on each floor, never in front of a door
    const lit = [];
    for (const r of rooms) {
      if (out.lanterns >= 16) break;
      if (doors.some((d) => Math.abs(d.x - r.x) + Math.abs(d.z - r.z) <= 2 && Math.abs(d.y - r.y) <= 1)) continue;
      if (![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([ax, az]) => solid(at(r.x + ax, r.y, r.z + az)))) continue;
      if (lit.some((l) => l.y === r.y && Math.max(Math.abs(l.x - r.x), Math.abs(l.z - r.z)) < 5)) continue;
      if (bot.findBlock({ point: new Vec3(r.x, r.y, r.z), maxDistance: 4, matching: (b) => /lantern|torch|glowstone|sea_lantern|shroomlight/.test(b.name) })) continue;
      await set(r.x, r.y, r.z, "minecraft:lantern");
      kept.push({ x: r.x, y: r.y, z: r.z, block: "minecraft:lantern", what: `${label} light` });
      lit.push(r);
      out.lanterns++;
    }
    out.doors = doors.length;
    await fixtures.add(kept).catch(() => {});   // the maintenance round keeps them (lib/fixtures.js)
    log(this.name, `${label}: entrance ${out.door ? `door added at ${out.door.x} ${out.door.y} ${out.door.z}` : "kept"}, ${out.steps} steps, ${out.lanterns} lanterns`);
    return out;
  }

  // Checks each stair flight a finished build placed (floorplan.flights
  // over its design and the built world around it, so a flight may start
  // on the ground outside the design) whose bottom is within CLIMB_NEAR
  // blocks of where the check began or of where the builder stands: first
  // in the world as it stands, then by climbing it, so every stair in a
  // design a bot builds is one bots can walk (the steps finishEntrance()
  // adds outside a raised door are not checked). A farther flight is
  // only logged; a stop ends the check. A flight that passes is logged;
  // it is not put on paths.json, whose cells maintenance lays as dirt
  // path and street names follow, nor on the route grid, which the road
  // survey maps from the sky. One that fails becomes a lessons hotspot,
  // not a to-do: no bot action fixes a stair, so a bot could close such
  // a to-do with the stair still broken.
  async checkStairs(blueprint, site, label) {
    const context = getContext(this), bot = this.bot;
    const design = new Map();
    let minY = Infinity, maxY = -Infinity;
    for (const block of blueprint.list) {
      const { x, y, z } = block;
      design.set(`${site.x + x},${site.y + y},${site.z + z}`, block.block);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    const live = (x, y, z) => bot.blockAt(new Vec3(x, y, z))?.name
      ?? "unloaded";
    // the design, and the built world around it: a stair that climbs
    // from the ground outside the design has a floor in front of it
    const planned = (x, y, z) => design.get(`${x},${y},${z}`)
      ?? live(x, y, z);
    const box = { x1: site.x + blueprint.minX, x2: site.x + blueprint.maxX,
      y1: site.y + minY, y2: site.y + maxY,
      z1: site.z + blueprint.minZ, z2: site.z + blueprint.maxZ };
    const start = bot.entity.position.clone();
    const steps = floorplan.flightSteps(planned, box);
    for (const flight of floorplan.flights(planned, steps)) {
      if (this.cancel) return;
      const { bottom, top } = flight;
      const where = `${bottom.x} ${bottom.y} ${bottom.z}`;
      // near where the check began or where the last climb ended
      const foot = new Vec3(bottom.x, bottom.y, bottom.z);
      const away = Math.min(start.distanceTo(foot),
        bot.entity.position.distanceTo(foot));
      if (away > CLIMB_NEAR) {
        log(this.name, `${label}: stairs at ${where} are ${Math.round(away)}`
          + ` blocks away, over ${CLIMB_NEAR}: not checked`);
        continue;
      }
      // the blocks to stand on, bottom landing to top landing
      const cells = [[bottom.x, bottom.y - 1, bottom.z],
        ...flight.steps.map((step) => [step.x, step.y, step.z]),
        [top.x, top.y - 1, top.z]];
      const problems = floorplan.flightProblems(live, flight);
      const climbed = problems.length || await this.climbFlight(cells);
      // a stop is not a broken stair
      if (this.cancel) return;
      if (!climbed) {
        problems.push(`I could not climb them from ${where} to `
          + `${top.x} ${top.y} ${top.z}`);
      }
      if (problems.length) {
        log(this.name, `${label}: stairs at ${where} fail the walk check: `
          + problems.join("; "));
        // no failed work entry: the build itself was finished
        context.lessons.hotspot({ by: this.name,
          label: `the ${label} stairs at ${where}`,
          reason: problems.join("; ") });
        continue;
      }
      log(this.name, `${label}: climbed the stairs at ${where}`);
    }
  }

  // Climbs from the first of cells (blocks to stand on) to the last: every
  // other one is a via point walked the way gotoAreaInner() walks an
  // area's via points (GoalNear 1, at the feet over the block), and the
  // last must be stood on (GoalBlock), 15 s each. Returns whether the
  // bot got onto the last.
  async climbFlight(cells) {
    const bot = this.bot;
    const via = cells.filter((cell, i) => i % 2 === 0
      || i === cells.length - 1);
    for (const [index, [x, y, z]] of via.entries()) {
      if (this.cancel) return false;
      const goal = index === via.length - 1
        ? new goals.GoalBlock(x, y + 1, z)
        : new goals.GoalNear(x + 0.5, y + 1, z + 0.5, 1);
      if (!(await withTimeout(bot.pathfinder.goto(goal), 15000)
        .then(() => true, () => false))) {
        bot.pathfinder.setGoal(null);
        return false;
      }
    }
    return true;
  }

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
    let site, plot;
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
        const size = Math.max(bp.maxX - bp.minX, bp.maxZ - bp.minZ) + 1;
        plot = await this.plotFor(style.replace(/_/g, " "),
          { want: size, least: size }, task.player);
        // throw, so the work record says failed and its to-do is blocked
        // for a retry, not closed as done
        if (!plot) throw new Error(`no free site for ${style}`);
        site = await this.siteOn(plot, bp).catch((error) => {
          getContext(this).land.release(plot);
          throw error;
        });
      }
      claim = {
        by: this.name, style, site,
        x1: site.x + bp.minX, x2: site.x + bp.maxX, z1: site.z + bp.minZ, z2: site.z + bp.maxZ,
      };
      (getContext(this).state?.claims || []).push(claim);
      getContext(this).saveState?.();
      if (plot) getContext(this).land.release(plot);
      await this.say(`Found a good spot at ${site.x} ${site.z}. Starting the ${style.replace(/_/g, " ")} now!`);
    }
    log(this.name, `building ${style} (${bp.list.length} blocks) at`, site);

    const corners = [
      [bp.minX - 3, bp.minZ - 3], [bp.maxX + 3, bp.minZ - 3],
      [bp.maxX + 3, bp.maxZ + 3], [bp.minX - 3, bp.maxZ + 3],
    ];
    let corner = 0, currentY = null, placed = 0;
    this.building = true;
    for (const b of bp.list) {
      if (await this.nightRest()) currentY = null;
      if (this.cancel) {
        await this.say("Okay, pausing the build here.");
        break;
      }
      const ax = site.x + b.x, ay = site.y + b.y, az = site.z + b.z;
      const existing = bot.blockAt(new Vec3(ax, ay, az));
      if (existing && existing.name === b.block.replace(/^minecraft:/, "").replace(/\[.*$/, "")) continue;
      if (b.y !== currentY || placed % 50 === 0) {
        currentY = b.y;
        await this.reachBuildSpot(site, corners[0], corners[corner++ % 4],
          b.y, site.y + b.y + 2);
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
    if (this.cancel) return;
    claim.done = true;
    if (style === "grand_manor") if (getContext(this)?.state) getContext(this).state.manorDone = true;
    claim.project = this.lastProjectId;
    getContext(this).saveState?.();
    {
      const key = task.home ? `${this.name.toLowerCase()} house` : `${style.replace(/_/g, " ")} ${site.x} ${site.z}`;
      const { places } = getContext(this).places;
      if (!places[key]) {
        places[key] = {
          x: site.x + Math.round((bp.minX + bp.maxX) / 2), y: site.y,
          z: site.z + bp.minZ - 2, source: "ai",
          desc: `${style.replace(/_/g, " ")} built by ${this.name}`,
          at: new Date().toISOString(),
        };
        getContext(this).savePlaces?.();
      }
      await getContext(this).works.registerBuilding(this, { projectId: this.lastProjectId, placeKey: key, title: task.home ? `${this.name}'s House` : style.replace(/_/g, " ").replace(/\b[a-z]/g, (c) => c.toUpperCase()),
        bbox: { x1: claim.x1, x2: claim.x2, z1: claim.z1, z2: claim.z2, y1: site.y, y2: site.y + (bp.maxY ?? 20) + 1 } }).catch((e) => log(this.name, "register failed:", e.message));
    }
    await this.checkStairs(bp, site, style.replace(/_/g, " "))
      .catch((error) => log(this.name, "stair check failed:",
        error.message));

    const midX = site.x + Math.round((bp.minX + bp.maxX) / 2);
    const midZ = site.z + Math.round((bp.minZ + bp.maxZ) / 2);
    const door = { x: midX, y: site.y + 1, z: site.z + bp.minZ - 2 };
    await rcon(`tp ${this.name} ${door.x} ${door.y} ${door.z}`);

    if (task.home && !(getContext(this).state?.houses || {})[this.name]) {
      (getContext(this).state?.houses || {})[this.name] = { style, x: site.x, y: site.y, z: site.z, door, inside: { x: midX, y: site.y + 1, z: midZ } };
      getContext(this).saveState?.();
      await rcon(`tp @e[type=minecraft:villager,name=${this.name},limit=1] ${midX} ${site.y + 1} ${midZ}`);
      await this.say(`My ${style.replace(/_/g, " ")} is finished! This is my home now, come visit anytime.`);
    } else {
      await this.say(`Done! The ${style.replace(/_/g, " ")} at ${site.x} ${site.z} is finished.`);
    }
  }


}


const descriptors = Object.getOwnPropertyDescriptors(Construction.prototype);
delete descriptors.constructor;
const constructionMethods = {};
for (const [name, desc] of Object.entries(descriptors)) {
  constructionMethods[name] = desc.value;
}

module.exports = {
  nameOf,
  BLUEPRINT_DIR,
  BUILD_DELAY_MS,
  STYLES,
  CITY,
  OPEN_GROUND,
  PASSABLE,
  SITE_CLEAR,
  loadBlueprint,
  importedStyles,
  matchImported,
  buildStyle,
  readyStyles,
  houseEntrance,
  overlapsClaim,
  constructionMethods,
};
