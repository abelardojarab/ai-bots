// Door labels: a glowing name sign at the main door(s) of every structure and villager house.
// labels.json is the shared table; any NPC can rebuild missing or broken signs from it, and renames update it.
const path = require("path");
const { log, rcon, readJSON, writeJSON } = require("./core");

const LABELS_PATH = path.join(__dirname, "..", "labels.json");
// The Wolf Ridge sign style (set by DaddyAbe79): dark oak signs with GLOWING YELLOW text, front and back. Every sign an
// NPC puts up or repairs uses it; restyleSigns() fixes signs that drifted (black text on dark wood is unreadable).
const SIGN_STYLE = { wood: "dark_oak", color: "yellow", glowing: true };
const styleNbt = (msgs) => {
  const side = `${msgs ? `messages:${msgs},` : ""}has_glowing_text:${SIGN_STYLE.glowing ? 1 : 0}b,color:"${SIGN_STYLE.color}"`;
  return `{front_text:{${side}},back_text:{${side}}}`;
};
// Dark woods where black text disappears; light-wood signs (oak stadium scoreboards, birch...) keep their own colours.
const DARK_SIGN = /^(dark_oak|spruce|mangrove|crimson|warped)_(wall_)?(hanging_)?sign$/;
const clean = (s) => String(s ?? "").replace(/["\\]/g, "").slice(0, 15);
// Greedy word wrap to sign lines (15 characters each); a single overlong word is cut.
const wrap = (text) => {
  const out = [];
  for (const w of String(text ?? "").replace(/["\\]/g, "").split(/\s+/).filter(Boolean)) {
    const last = out.length - 1;
    if (last >= 0 && (out[last] + " " + w).length <= 15) out[last] += " " + w;
    else out.push(w.slice(0, 15));
  }
  return out;
};
// Sign text is plain strings: messages:["bread",...]. The old JSON-string form messages:['"bread"'] shows the quote
// marks in game (26.x reads it as a literal string) - this is what signs written with q(JSON.stringify(...)) look like.
const QUOTED = /messages: \[[^\]]*'"/;
// Chest/barrel labels (group "chest"): a dark oak wall sign right above the container (or on its open side when the
// block above is taken), naming what is inside. Every labeled container in behaviors.json must have one.
const CHEST_GROUPS = new Set(["chest", "room"]);

class Labels {
  constructor() { this.data = readJSON(LABELS_PATH, { labels: [] }); }
  save() { writeJSON(LABELS_PATH, this.data); }
  all() { return this.data.labels; }
  forPlace(place) { return this.data.labels.filter((l) => l.place === place); }

  lines(l) {
    if (Array.isArray(l.lines)) return [...l.lines.map(clean), "", "", ""].slice(0, 4);
    // word-wrap title and subtitle (15 characters fit on a sign line) instead of cutting "Restaurant & Ba"
    const t = wrap(l.title).slice(0, 2), sub = wrap(l.subtitle).slice(0, 2);
    const body = t.length === 1 ? ["", ...t, ...sub] : [...t, ...sub];
    return [...body, "", "", ""].slice(0, 4);
  }
  async place(l) {
    const block = l.kind === "wall" ? `minecraft:dark_oak_wall_sign[facing=${l.facing}]` : `minecraft:dark_oak_sign[rotation=${l.rotation ?? 0}]`;
    const has = await rcon(`execute if block ${l.x} ${l.y} ${l.z} #minecraft:all_signs`);
    const darkOak = await rcon(`execute if block ${l.x} ${l.y} ${l.z} ${block.replace(/\[.*$/, "")}`);
    let rebuilt = false;
    if (!has || !/passed/i.test(has) || !/passed/i.test(darkOak ?? "")) {
      if (l.kind !== "wall" && l.post) await rcon(`setblock ${l.x} ${l.y - 1} ${l.z} minecraft:dark_oak_fence`);
      await rcon(`setblock ${l.x} ${l.y} ${l.z} ${block}`);
      rebuilt = true;
    }
    const msgs = `[${this.lines(l).map((s) => `"${s}"`).join(",")}]`;
    await rcon(`data merge block ${l.x} ${l.y} ${l.z} ${styleNbt(msgs)}`);
    return rebuilt;
  }
  // Rewrite a sign whose text was stored as JSON strings ('"bread"', shown WITH the quote marks) to plain strings.
  async unquoteSign(x, y, z) {
    const raw = await rcon(`data get block ${x} ${y} ${z}`);
    if (!raw || !QUOTED.test(raw)) return false;
    const side = (name) => {
      const m = raw.match(new RegExp(`${name}: \\{[^}]*?messages: \\[([^\\]]*)\\]`));
      if (!m) return null;
      const lines = [...m[1].matchAll(/'((?:[^'\\\\]|\\\\.)*)'|"((?:[^"\\\\]|\\\\.)*)"/g)].map((x) => (x[1] ?? x[2]).replace(/^"(.*)"$/, "$1"));
      return lines.length === 4 ? `${name}:{messages:[${lines.map((t) => `"${t.replace(/["\\\\]/g, "")}"`).join(",")}]}` : null;
    };
    const parts = [side("front_text"), side("back_text")].filter(Boolean);
    if (!parts.length) return false;
    await rcon(`data merge block ${x} ${y} ${z} {${parts.join(",")}}`);
    return true;
  }
  // Registered containers with no chest label next to them: [{place, label, x, y, z}]. Maintenance and the tests use it.
  missingChestLabels(containers) {
    const signs = this.data.labels.filter((l) => l.group === "chest");
    return containers.filter((c) => !signs.some((l) => Math.abs(l.x - c.x) + Math.abs(l.z - c.z) <= 1 && (l.y === c.y || l.y === c.y + 1)));
  }
  // Bring every sign a bot can see (within `radius`) to the town style. Only the text colour/glow changes, never the
  // words - except quote marks from the old JSON-string format, which are stripped on any wood.
  async restyleSigns(bot, radius = 96) {
    if (!bot?.registry) return 0;
    const ids = Object.values(bot.registry.blocksByName).filter((b) => DARK_SIGN.test(b.name)).map((b) => b.id);
    const anySign = Object.values(bot.registry.blocksByName).filter((b) => /_sign$/.test(b.name)).map((b) => b.id);
    let unquoted = 0;
    for (const p of bot.findBlocks({ matching: anySign, maxDistance: radius, count: 800 })) if (await this.unquoteSign(p.x, p.y, p.z)) unquoted++;
    if (unquoted) log("labels", `stripped quote marks from ${unquoted} sign(s)`);
    let fixed = 0;
    for (const p of bot.findBlocks({ matching: ids, maxDistance: radius, count: 800 })) {
      const raw = await rcon(`data get block ${p.x} ${p.y} ${p.z} front_text`);
      if (!raw || /has_glowing_text: 1b/.test(raw) && raw.includes(`color: "${SIGN_STYLE.color}"`)) continue;
      if (!/messages/.test(raw)) continue;
      await rcon(`data merge block ${p.x} ${p.y} ${p.z} ${styleNbt(null)}`);
      fixed++;
    }
    if (fixed) log("labels", `restyled ${fixed} sign(s) to the town style (glowing ${SIGN_STYLE.color})`);
    return fixed + unquoted;
  }
  async rebuild(filter = () => true) {
    let rebuilt = 0, checked = 0;
    for (const l of this.data.labels.filter(filter)) {
      checked++;
      if (await this.place(l)) rebuilt++;
    }
    if (rebuilt) log("labels", `rebuilt ${rebuilt} of ${checked} labels`);
    return { checked, rebuilt };
  }
  async rename(oldPlace, newPlace, newTitle) {
    const hits = this.data.labels.filter((l) => l.place === oldPlace);
    for (const l of hits) {
      l.place = newPlace;
      l.title = newTitle ?? newPlace;
    }
    if (hits.length) { this.save(); for (const l of hits) await this.place(l); }
    return hits.length;
  }
}

module.exports = { SIGN_STYLE, CHEST_GROUPS, styleNbt, wrap, Labels };
