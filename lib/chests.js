// City-wide chest registry: one place any NPC can ask "what's kept where" instead of only knowing its own
// building's chests. Merges the City Storehouse's category chests (lib/storehouse.js / config/storehouse.json)
// with any other named building's labeled chests declared in config/behaviors.json (currently the French Cuisine
// restaurant's garde-manger). Add a new building's chests to behaviors.json under its own key with a
// `{sortedChests: {itemId: [x,y,z]}}` (or similarly shaped) map and register it in EXTRA_SOURCES below.
const store = require("./storehouse");

// [place name, behaviors.json key, path to the {item: [x,y,z]} map under that key]
const EXTRA_SOURCES = [["french cuisine", "restaurant", "sortedChests"], ["french cuisine", "restaurant", "stockChests"], ["french cuisine", "restaurant", "pantry"]];

class Chests {
  constructor(D) { this.D = D; }

  // Every named chest we know about: [{place, item, x, y, z, kind}]
  all() {
    const out = [];
    for (const [cat, v] of Object.entries(store.LAYOUT.categories ?? {})) {
      for (const [x, y, z] of v.chests ?? []) out.push({ place: "storehouse", label: cat, item: v.sample?.replace(/^minecraft:/, "") ?? null, x, y, z, kind: "category" });
    }
    const b = this.D?.behaviors ?? require("../config/behaviors.json");
    for (const [place, key, field] of EXTRA_SOURCES) {
      const map = b[key]?.[field];
      if (!map) continue;
      for (const [item, pos] of Object.entries(map)) out.push({ place, label: item.replace(/_/g, " "), item, x: pos[0], y: pos[1], z: pos[2], kind: "sorted" });
    }
    return out;
  }

  // Where is `item` kept? Checks named/sorted chests first (exact item match), then falls back to the
  // storehouse's category system (which is grouped by item type, e.g. all fish share one chest).
  find(item) {
    const id = item.replace(/^minecraft:/, "");
    const exact = this.all().find((c) => c.item === id);
    if (exact) return exact;
    const cat = store.categoryFor(`minecraft:${id}`);
    const chest = store.chestFor(cat);
    return chest ? { place: "storehouse", label: cat, item: id, x: chest[0], y: chest[1], z: chest[2], kind: "category" } : null;
  }

  // One-line-per-place summary for LLM context, so any NPC can answer "where's the X" or "what's in the Y chest".
  describe() {
    const groups = {};
    for (const c of this.all()) (groups[c.place] ??= []).push(c.label);
    return Object.entries(groups).map(([place, labels]) => `${place} chests: ${[...new Set(labels)].join(", ")}`).join(". ");
  }
}

module.exports = { Chests };
