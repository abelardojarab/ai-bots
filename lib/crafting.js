// Crafting at the storehouse workshop: vanilla-style recipes that use up materials from the shared inventory,
// plus enchanting (costs lapis) and naming. Uncraftable treasures (trident, name tag...) use rare materials instead.
const RECIPES = {
  fishing_rod: { stick: 3, string: 2 },
  bow: { stick: 3, string: 3 },
  crossbow: { stick: 3, string: 2, iron_ingot: 1, tripwire_hook: 1 },
  arrow: { flint: 1, stick: 1, feather: 1, _makes: 4 },
  shield: { oak_planks: 6, iron_ingot: 1 },
  shears: { iron_ingot: 2 },
  bucket: { iron_ingot: 3 },
  compass: { iron_ingot: 4, redstone: 1 },
  clock: { gold_ingot: 4, redstone: 1 },
  spyglass: { copper_ingot: 2, amethyst_shard: 1 },
  torch: { coal: 1, stick: 1, _makes: 4 },
  lantern: { iron_nugget: 8, torch: 1 },
  bread: { wheat: 3 },
  cake: { wheat: 3, sugar: 2, egg: 1, milk_bucket: 3 },
  cookie: { wheat: 2, cocoa_beans: 1, _makes: 8 },
  golden_apple: { gold_ingot: 8, apple: 1 },
  book: { paper: 3, leather: 1 },
  saddle: { leather: 3, iron_ingot: 1 },
  lead: { string: 4, slime_ball: 1, _makes: 2 },
  flower_pot: { brick: 3 },
  chest: { oak_planks: 8 },
  crafting_table: { oak_planks: 4 },
  // redstone parts for lamp posts, elevators and machines
  // (the redstone comes from the deep mine tunnel)
  redstone_torch: { redstone: 1, stick: 1 },
  redstone_lamp: { redstone: 4, glowstone: 1 },
  daylight_detector: { glass: 3, quartz: 3, oak_slab: 3 },
  repeater: { stone: 3, redstone_torch: 2, redstone: 1 },
  comparator: { stone: 3, redstone_torch: 3, quartz: 1 },
  piston: { oak_planks: 3, cobblestone: 4, iron_ingot: 1, redstone: 1 },
  sticky_piston: { piston: 1, slime_ball: 1 },
  observer: { cobblestone: 6, redstone: 2, quartz: 1 },
  hopper: { iron_ingot: 5, chest: 1 },
  lever: { stick: 1, cobblestone: 1 },
  // the villagers' workstations (WORKSTATIONS in lib/villagers.js), and
  // the parts of theirs that are crafted too
  barrel: { oak_planks: 6, oak_slab: 2 },
  blast_furnace: { iron_ingot: 5, furnace: 1, smooth_stone: 3 },
  brewing_stand: { blaze_rod: 1, cobblestone: 3 },
  cartography_table: { paper: 2, oak_planks: 4 },
  cauldron: { iron_ingot: 7 },
  composter: { oak_slab: 7 },
  fletching_table: { flint: 2, oak_planks: 4 },
  grindstone: { stick: 2, stone_slab: 1, oak_planks: 2 },
  lectern: { oak_slab: 4, bookshelf: 1 },
  loom: { string: 2, oak_planks: 2 },
  smithing_table: { iron_ingot: 2, oak_planks: 4 },
  smoker: { oak_log: 4, furnace: 1 },
  stonecutter: { iron_ingot: 1, stone: 3 },
  furnace: { cobblestone: 8 },
  bookshelf: { oak_planks: 6, book: 3 },
  oak_slab: { oak_planks: 3, _makes: 6 },
  stone_slab: { stone: 3, _makes: 6 },
  smooth_stone_slab: { smooth_stone: 3, _makes: 6 },
  armor_stand: { stick: 6, smooth_stone_slab: 1 },
  white_carpet: { white_wool: 2, _makes: 3 },
  white_banner: { white_wool: 6, stick: 1 },
  // treasures that can't be crafted in vanilla: made from rare materials in the storehouse
  trident: { diamond: 3, prismarine_shard: 4, _treasure: true },
  name_tag: { paper: 1, string: 1, _treasure: true },
  totem_of_undying: { emerald_block: 1, gold_block: 2, _treasure: true },
  elytra: { phantom_membrane: 4, diamond: 2, _treasure: true },
};
const TIERS = {
  leather: "leather", wooden: "oak_planks", stone: "cobblestone",
  iron: "iron_ingot", golden: "gold_ingot", diamond: "diamond",
};
const TOOL_SHAPES = { sword: 2, pickaxe: 3, axe: 3, shovel: 1, hoe: 2, helmet: 5, chestplate: 8, leggings: 7, boots: 4 };
for (const [tier, mat] of Object.entries(TIERS)) {
  for (const [shape, n] of Object.entries(TOOL_SHAPES)) {
    const isArmor = ["helmet", "chestplate", "leggings", "boots"].includes(shape);
    if (isArmor && tier === "wooden") continue;
    if (!isArmor && tier === "leather") continue;
    if (isArmor && tier === "stone") continue;
    const id = `${tier === "golden" && isArmor ? "golden" : tier}_${shape}`;
    RECIPES[id] = isArmor ? { [mat]: n } : { [mat]: n, ...(shape === "sword" || shape === "hoe" || shape === "shovel" ? { stick: shape === "shovel" ? 2 : shape === "sword" ? 1 : 2 } : { stick: 2 }) };
  }
}
for (const shape of Object.keys(TOOL_SHAPES)) {
  RECIPES[`netherite_${shape}`] = { [`diamond_${shape}`]: 1, netherite_ingot: 1, netherite_upgrade_smithing_template: 1 };
}

// Enchantments that make sense per item (vanilla ids, max levels).
const ENCH = {
  sword: { sharpness: 5, smite: 5, bane_of_arthropods: 5, knockback: 2, fire_aspect: 2, looting: 3, sweeping_edge: 3, unbreaking: 3, mending: 1 },
  axe: { sharpness: 5, efficiency: 5, fortune: 3, silk_touch: 1, unbreaking: 3, mending: 1 },
  pickaxe: { efficiency: 5, fortune: 3, silk_touch: 1, unbreaking: 3, mending: 1 },
  shovel: { efficiency: 5, fortune: 3, silk_touch: 1, unbreaking: 3, mending: 1 },
  hoe: { efficiency: 5, fortune: 3, silk_touch: 1, unbreaking: 3, mending: 1 },
  trident: { loyalty: 3, impaling: 5, riptide: 3, channeling: 1, unbreaking: 3, mending: 1 },
  bow: { power: 5, punch: 2, flame: 1, infinity: 1, unbreaking: 3, mending: 1 },
  crossbow: { quick_charge: 3, multishot: 1, piercing: 4, unbreaking: 3, mending: 1 },
  fishing_rod: { lure: 3, luck_of_the_sea: 3, unbreaking: 3, mending: 1 },
  helmet: { protection: 4, respiration: 3, aqua_affinity: 1, unbreaking: 3, mending: 1 },
  chestplate: { protection: 4, thorns: 3, unbreaking: 3, mending: 1 },
  leggings: { protection: 4, swift_sneak: 3, unbreaking: 3, mending: 1 },
  boots: { protection: 4, feather_falling: 4, depth_strider: 3, soul_speed: 3, unbreaking: 3, mending: 1 },
  shears: { efficiency: 5, unbreaking: 3, mending: 1 },
  shield: { unbreaking: 3, mending: 1 },
};
const CONFLICTS = [["sharpness", "smite", "bane_of_arthropods"], ["fortune", "silk_touch"], ["loyalty", "riptide"], ["channeling", "riptide"], ["infinity", "mending"], ["multishot", "piercing"], ["depth_strider", "frost_walker"]];

function enchantSlot(id) {
  const k = Object.keys(ENCH).find((s) => id === s || id.endsWith(`_${s}`));
  return k ? ENCH[k] : null;
}

// "best" / named enchantments -> a valid enchantment map for the item
function chooseEnchantments(id, wanted = []) {
  const allowed = enchantSlot(id);
  if (!allowed) return {};
  const pick = {};
  const names = wanted.length ? wanted : Object.keys(allowed);
  for (const raw of names) {
    const name = raw.toLowerCase().replace(/[^a-z_]/g, "_").replace(/_+$/, "");
    const key = Object.keys(allowed).find((k) => k === name || k.startsWith(name) || name.startsWith(k));
    if (!key) continue;
    if (CONFLICTS.some((g) => g.includes(key) && g.some((o) => o !== key && pick[o]))) continue;
    pick[key] = allowed[key];
  }
  return pick;
}

function resolveItem(text, itemsByName) {
  const words = String(text ?? "").toLowerCase().replace(/minecraft:/g, "").replace(/[^a-z0-9_ ]/g, " ").split(/\s+/).filter(Boolean);
  const stop = new Set(["a", "an", "the", "me", "my", "enchanted", "enchant", "with", "and", "make", "craft", "build", "bring", "please", "new", "some", "one", "best", "max", "maxed"]);
  const core = words.filter((w) => !stop.has(w));
  for (let len = Math.min(4, core.length); len >= 1; len--) {
    for (let i = 0; i + len <= core.length; i++) {
      let id = core.slice(i, i + len).join("_");
      if (itemsByName[id]) return id;
      id = id.replace(/s$/, "");
      if (itemsByName[id]) return id;
    }
  }
  if (core.includes("rod") || core.includes("fishing")) return "fishing_rod";
  if (core.includes("sword")) return "diamond_sword";
  if (core.includes("pickaxe") || core.includes("pick")) return "diamond_pickaxe";
  return null;
}

// Returns what making one id uses: { take, left }, both { item: count }.
// take comes from the stock, where inStock(item) says how many there are;
// parts the stock lacks are crafted too, and left is what those recipes
// make over. Returns null when the stock can't make it. No recipe needs
// a part made in batches twice, so left is not drawn on.
function materialsFor(id, inStock) {
  const take = {}, left = {};
  // Puts count of item aside: from the stock first, then crafted. Returns
  // whether there are enough.
  const get = (item, count) => {
    const stocked = Math.min(count, inStock(item) - (take[item] ?? 0));
    if (stocked) take[item] = (take[item] ?? 0) + stocked;
    return stocked === count || make(item, count - stocked);
  };
  const make = (item, count) => {
    if (!RECIPES[item]) return false;
    const { _makes: makes = 1, ...parts } = RECIPES[item];
    const batches = Math.ceil(count / makes);
    const enough = Object.entries(parts)
      .every(([part, each]) => get(part, each * batches));
    const over = batches * makes - count;
    if (over) left[item] = over;
    return enough;
  };
  return make(id, 1) ? { take, left } : null;
}

// Returns note with the recipe of id added, or null when note has it
// already. id is one of RECIPES whose entry has only ingredients (no _makes
// or _treasure).
function addRecipe(note, id) {
  const parts = Object.entries(RECIPES[id])
    .map(([item, count]) => `${count} ${item}`).join(" + ");
  const recipe = `${id}: ${parts}.`.replace(/_/g, " ");
  return note.includes(recipe) ? null : `${note} ${recipe}`.trim();
}

module.exports = {
  RECIPES, ENCH, chooseEnchantments, enchantSlot, resolveItem, materialsFor,
  addRecipe,
};
