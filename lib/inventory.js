// The town's shared inventory: everything in the City Storehouse (including enchanted and named items),
// one record that every NPC reads, plus withdraw/deposit helpers used for crafting and gifts.
const path = require("path");
const { log, rcon, readJSON, writeJSON } = require("./core");
const store = require("./storehouse");

const INV_PATH = path.join(__dirname, "..", "inventory.json");

// Split the SNBT list returned by `data get block ... Items` into items (handles nested component braces).
function parseItems(text) {
  const s = String(text ?? "");
  const start = s.indexOf("[{");
  if (start < 0) return [];
  const items = [];
  let depth = 0, from = -1, inStr = false;
  for (let i = start + 1; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' && s[i - 1] !== "\\") inStr = !inStr;
    if (inStr) continue;
    if (ch === "{") { if (depth === 0) from = i; depth++; }
    else if (ch === "}") {
      depth--;
      if (depth === 0 && from >= 0) {
        const obj = s.slice(from, i + 1);
        const slot = Number(obj.match(/Slot: (\d+)b/)?.[1]);
        const id = obj.match(/\bid: "([^"]+)"/)?.[1];
        const count = Number(obj.match(/\bcount: (\d+)/)?.[1] ?? 1);
        const ci = obj.indexOf("components: ");
        const components = ci >= 0 ? obj.slice(ci + 12, obj.length - 1).trim() : null;
        if (id) items.push({ slot, id, count, components });
      }
    } else if (ch === "]" && depth === 0) break;
  }
  return items;
}

async function chestItems([x, y, z]) {
  return parseItems(await rcon(`data get block ${x} ${y} ${z} Items`));
}

// {"minecraft:a": X, "minecraft:b": Y}  ->  [minecraft:a=X,minecraft:b=Y]  (only the top-level keys are rewritten)
function componentsToSpec(c) {
  if (!c) return "";
  const body = c.trim().replace(/^\{/, "").replace(/\}$/, "");
  const parts = [];
  let depth = 0, inStr = false, from = 0;
  for (let i = 0; i <= body.length; i++) {
    const ch = body[i];
    if (ch === '"' && body[i - 1] !== "\\") inStr = !inStr;
    if (inStr) continue;
    if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") depth--;
    else if ((ch === "," && depth === 0) || i === body.length) { parts.push(body.slice(from, i).trim()); from = i + 1; }
  }
  return `[${parts.filter(Boolean).map((p) => p.replace(/^"([^"]+)":\s*/, "$1=")).join(",")}]`;
}

function describeComponents(c) {
  if (!c) return "";
  const parts = [];
  const name = c.match(/"minecraft:custom_name": "([^"]+)"/)?.[1];
  if (name) parts.push(`named "${name}"`);
  const ench = c.match(/"minecraft:enchantments": \{([^}]*)\}/)?.[1];
  if (ench) parts.push(ench.replace(/"minecraft:/g, "").replace(/"/g, "").replace(/: /g, " "));
  return parts.join(", ");
}

class Inventory {
  constructor() {
    this.data = readJSON(INV_PATH, { items: {}, special: [], updated: null });
  }
  allChests() {
    const out = [];
    for (const [cat, info] of Object.entries(store.LAYOUT.categories)) for (const c of info.chests) out.push({ cat, pos: c });
    for (const c of store.LAYOUT.input ?? []) out.push({ cat: "Sorting (copper chests)", pos: c });
    return out;
  }
  async refresh() {
    const items = {}, special = [];
    for (const { cat, pos } of this.allChests()) {
      for (const it of await chestItems(pos)) {
        const key = it.id.replace(/^minecraft:/, "");
        items[key] ??= { count: 0, where: cat };
        items[key].count += it.count;
        if (it.components) special.push({ id: key, count: it.count, desc: describeComponents(it.components), where: cat, pos, slot: it.slot });
      }
    }
    this.data = { items, special, updated: new Date().toISOString() };
    try { writeJSON(INV_PATH, this.data); } catch (e) { log("inventory", "save failed:", e.message); }
    return this.data;
  }
  count(id) { return this.data.items[id.replace(/^minecraft:/, "")]?.count ?? 0; }
  summary(limit = 45) {
    const list = Object.entries(this.data.items).sort((a, b) => b[1].count - a[1].count).slice(0, limit).map(([k, v]) => `${k} x${v.count}`);
    const sp = this.data.special.slice(0, 12).map((s) => `${s.id}${s.desc ? ` (${s.desc})` : ""}`);
    return `Storehouse stock${this.data.updated ? ` (checked ${this.data.updated.slice(11, 16)})` : ""}: ${list.join(", ") || "empty"}` +
      (sp.length ? `. Special items: ${sp.join("; ")}` : "");
  }

  // Take items out of the storehouse (any chest that has them). Returns how many were taken.
  async withdraw(id, count, exact = null) {
    const full = id.startsWith("minecraft:") ? id : `minecraft:${id}`;
    let left = count;
    const taken = [];
    for (const { pos } of this.allChests()) {
      if (left <= 0) break;
      const [x, y, z] = pos;
      for (const it of await chestItems(pos)) {
        if (left <= 0) break;
        if (it.id !== full) continue;
        if (exact !== null && it.components !== exact) continue;
        const take = Math.min(left, it.count);
        const rest = it.count - take;
        const spec = `${full}${componentsToSpec(it.components)}`;
        const reply = await rcon(
          `item replace block ${x} ${y} ${z} container.${it.slot} with ` +
          (rest > 0 ? `${spec} ${rest}` : "minecraft:air"));
        if (!/^Replaced/.test(reply)) continue;
        taken.push({ components: it.components, count: take });
        left -= take;
      }
    }
    return { taken: count - left, stacks: taken };
  }
  async deposit(id, count) { return store.deposit(id, count); }
  async depositSpec(spec) {
    // an item with components goes into the first free slot of its category
    const id = spec.match(/^(minecraft:[a-z0-9_]+)/)?.[1];
    const cat = store.LAYOUT.categories[store.categoryFor(id)] ?? store.LAYOUT.categories.Misc;
    for (const [x, y, z] of cat.chests) {
      const used = new Set((await chestItems([x, y, z])).map((i) => i.slot));
      for (let slot = 0; slot < 27; slot++) {
        if (used.has(slot)) continue;
        const reply = await rcon(`item replace block ${x} ${y} ${z} ` +
          `container.${slot} with ${spec} 1`);
        if (!/^Replaced/.test(reply)) return null;
        return { chest: [x, y, z], category: store.categoryFor(id) };
      }
    }
    return null;
  }
}

module.exports = { Inventory, parseItems, componentsToSpec };
