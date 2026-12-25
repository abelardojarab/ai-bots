// The City Storehouse: every NPC puts what the town produces into the right labeled chest.
const path = require("path");
const { rcon, readJSON } = require("./core");

const LAYOUT = readJSON(path.join(__dirname, "..", "config", "storehouse.json"), { categories: {}, input: [], hives: [] });

const RULES = [
  ["Honey & Milk", /honey|milk/],
  ["Fish", /^(cod|salmon|tropical_fish|pufferfish|cooked_cod|cooked_salmon)$/],
  ["Crops & Seeds", /seeds|^wheat$|^beetroot$|^sugar_cane$|^pumpkin$|^melon$|^cocoa_beans$|^nether_wart$/],
  ["Food", /bread|beef|porkchop|mutton|chicken|rabbit|potato|carrot|apple|cookie|pie|cake|stew|soup|melon_slice|berries|dried_kelp|golden_carrot/],
  ["Animal Goods", /wool|leather|egg|feather|rabbit_hide|scute|ink_sac|bone|string/],
  ["Wood", /_log$|_wood$|planks|(^|_)stick$|bamboo/],
  ["Diamonds & Gems", /diamond|emerald|amethyst|lapis|quartz|prismarine_crystals/],
  ["Ores & Ingots", /ingot|raw_|_ore$|nugget|^coal|charcoal|copper/],
  ["Redstone", /redstone|repeater|comparator|piston|observer|hopper|lamp|dispenser|dropper|target|daylight|sculk|sensor|tripwire|lever|button|rail|minecart|slime|crafter/],
  ["Stone & Bricks", /stone|brick|deepslate|andesite|diorite|granite|sand$|gravel|clay|terracotta|concrete|tuff|calcite|glass/],
  ["Weapons & Armor", /sword|bow$|crossbow|arrow|trident|helmet|chestplate|leggings|boots|shield|mace/],
  ["Tools", /pickaxe|shovel|_axe$|_hoe$|shears|fishing_rod|flint_and_steel|bucket|spyglass|brush/],
  ["Potions", /potion|glass_bottle|blaze|brewing|fermented|ghast_tear|magma_cream/],
  ["Books & Maps", /book|map|paper|compass|clock/],
  ["Flowers & Decor", /flower|tulip|daisy|orchid|allium|bluet|poppy|dandelion|cornflower|lily|sapling|azalea|_dye$|pot$|candle|lantern|banner|painting/],
];
const SINGLE = /bucket|sword|pickaxe|shovel|_axe$|_hoe$|bow$|helmet|chestplate|leggings|boots|potion|saddle|cake|minecart|shears|fishing_rod|trident|shield|written_book|enchanted_book|music_disc|name_tag/;
// The server refuses a bigger stack of these. The colon leaves out turtle
// and spawn eggs, which stack to 64.
const SIXTEEN = new RegExp(":(blue_|brown_)?egg$|snowball|_pearl$"
  + "|honey_bottle|armor_stand"
  + "|_sign$|_banner$");

function categoryFor(id) {
  const n = id.replace(/^minecraft:/, "");
  return (RULES.find(([, re]) => re.test(n)) ?? ["Misc"])[0];
}

async function slotsOf(x, y, z) {
  const { parseItems } = require("./inventory");
  const used = new Map();
  for (const it of parseItems(await rcon(`data get block ${x} ${y} ${z} Items`))) used.set(it.slot, { id: it.id, count: it.components ? 999 : it.count });
  return used;
}

// Put `count` of an item into its category's chests. Returns how many were
// stored: a slot counts only when the server says that it was filled.
async function deposit(itemId, count) {
  const id = itemId.startsWith("minecraft:") ? itemId : `minecraft:${itemId}`;
  const cat = LAYOUT.categories[categoryFor(id)] ?? LAYOUT.categories.Misc;
  if (!cat) return 0;
  const max = SINGLE.test(id) ? 1 : SIXTEEN.test(id) ? 16 : 64;
  let left = count;
  for (const [x, y, z] of cat.chests) {
    const used = await slotsOf(x, y, z);
    for (let slot = 0; slot < 27 && left > 0; slot++) {
      const s = used.get(slot);
      if (s && (s.id !== id || s.count >= max)) continue;
      const put = Math.min(left, max - (s?.count ?? 0));
      const r = await rcon(`item replace block ${x} ${y} ${z} container.${slot} with ${id} ${(s?.count ?? 0) + put}`);
      if (!/^Replaced/.test(r)) return count - left;
      left -= put;
    }
    if (left <= 0) break;
  }
  return count - left;
}

// Full beehives near the storehouse give honey bottles.
async function collectHoney() {
  let bottles = 0;
  for (const [x, y, z] of LAYOUT.hives ?? []) {
    const r = await rcon(`execute if block ${x} ${y} ${z} minecraft:beehive[honey_level=5]`);
    if (!r || !/passed/i.test(r)) continue;
    await rcon(`setblock ${x} ${y} ${z} minecraft:beehive[facing=south,honey_level=0] replace`);
    bottles += await deposit("minecraft:honey_bottle", 3);
  }
  return bottles;
}

function chestFor(category) { return LAYOUT.categories[category]?.chests?.[0] ?? null; }

// Ensure bees in the storehouse apiary hives so honey is produced
async function ensureBees() {
  let summoned = 0;
  for (const [x, y, z] of LAYOUT.hives ?? []) {
    const nearby = await rcon(`execute positioned ${x} ${y} ${z} if entity @e[type=minecraft:bee,distance=..12]`);
    if (!nearby || !/passed/i.test(nearby)) {
      for (let i = 0; i < 3; i++) {
        await rcon(`summon minecraft:bee ${x + 0.5} ${y + 1} ${z + 0.5} {PersistenceRequired:1b,HivePos:[I;${x},${y},${z}]}`);
        summoned++;
      }
    }
  }
  return summoned;
}

module.exports = { deposit, collectHoney, ensureBees, categoryFor, chestFor, LAYOUT };
