const test = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const crafting = require("../lib/crafting");

test("crafting.resolveItem - resolves item names from natural text", () => {
  const mockRegistry = {
    diamond_sword: { id: 1, name: "diamond_sword" },
    fishing_rod: { id: 2, name: "fishing_rod" },
    oak_planks: { id: 3, name: "oak_planks" },
    bread: { id: 4, name: "bread" },
    iron_pickaxe: { id: 5, name: "iron_pickaxe" },
  };

  assert.equal(crafting.resolveItem("can you make me a diamond sword please", mockRegistry), "diamond_sword");
  assert.equal(crafting.resolveItem("bring me a fishing rod", mockRegistry), "fishing_rod");
  assert.equal(crafting.resolveItem("craft some bread", mockRegistry), "bread");
  assert.equal(crafting.resolveItem("give me an iron pickaxe", mockRegistry), "iron_pickaxe");
});

test("crafting.RECIPES - defines expected ingredients for core tools and items", () => {
  assert.ok(crafting.RECIPES.fishing_rod, "fishing_rod recipe must exist");
  assert.deepEqual(crafting.RECIPES.fishing_rod, { stick: 3, string: 2 });

  assert.ok(crafting.RECIPES.diamond_sword, "diamond_sword recipe must exist");
  assert.deepEqual(crafting.RECIPES.diamond_sword, { diamond: 2, stick: 1 });

  assert.ok(crafting.RECIPES.bow, "bow recipe must exist");
  assert.deepEqual(crafting.RECIPES.bow, { stick: 3, string: 3 });
});

test("crafting.chooseEnchantments - applies level caps and respects conflicts", () => {
  // Sword enchantments
  const ench = crafting.chooseEnchantments("diamond_sword", ["sharpness", "unbreaking", "looting"]);
  assert.ok(ench.sharpness <= 5, "sharpness cap is 5");
  assert.ok(ench.unbreaking <= 3, "unbreaking cap is 3");
  assert.ok(ench.looting <= 3, "looting cap is 3");

  // Conflicts: sharpness and smite are mutually exclusive
  const conflictEnch = crafting.chooseEnchantments("diamond_sword", ["sharpness", "smite"]);
  const hasSharpness = "sharpness" in conflictEnch;
  const hasSmite = "smite" in conflictEnch;
  assert.ok(!(hasSharpness && hasSmite), "sharpness and smite must not be chosen together");
});

test("crafting.RECIPES - lamp posts and machines are craftable", () => {
  const expected = {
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
  };
  for (const [id, recipe] of Object.entries(expected)) {
    assert.deepEqual(crafting.RECIPES[id], recipe, id);
  }
});

test("workstations and their parts are made as in the game", () => {
  const data = require("minecraft-data")("1.21.4");
  // Returns a game recipe in the form RECIPES has.
  const own = ({ inShape, result }) => {
    const recipe = result.count > 1 ? { _makes: result.count } : {};
    for (const item of inShape.flat()) {
      if (item === null) continue;
      const { name } = data.items[item];
      recipe[name] = (recipe[name] ?? 0) + 1;
    }
    return recipe;
  };
  for (const id of ["barrel", "blast_furnace", "brewing_stand",
    "cartography_table", "cauldron", "composter", "fletching_table",
    "grindstone", "lectern", "loom", "smithing_table", "smoker",
    "stonecutter", "furnace", "bookshelf", "oak_slab", "stone_slab"]) {
    const game = data.recipes[data.itemsByName[id].id].map(own);
    const ours = crafting.RECIPES[id];
    assert.ok(game.some((recipe) => isDeepStrictEqual(recipe, ours)), id);
  }
});

test("what a station uses: stock first, then crafted parts, no more than "
  + "there is", () => {
  const uses = (id, stock) =>
    crafting.materialsFor(id, (item) => stock[item] ?? 0);
  assert.deepEqual(uses("barrel", { oak_planks: 6, oak_slab: 2 }),
    { take: { oak_planks: 6, oak_slab: 2 }, left: {} });
  // one slab is there; the other comes from a batch of 6
  assert.deepEqual(uses("barrel", { oak_planks: 9, oak_slab: 1 }),
    { take: { oak_planks: 9, oak_slab: 1 }, left: { oak_slab: 5 } });
  assert.equal(uses("barrel", { oak_planks: 8, oak_slab: 1 }), null);
  // 6 slabs are one whole batch
  assert.deepEqual(uses("composter", { oak_planks: 3, oak_slab: 1 }),
    { take: { oak_planks: 3, oak_slab: 1 }, left: {} });
  // 7 slabs take two batches; a bookshelf's 3 books are 3 crafts
  assert.deepEqual(uses("composter", { oak_planks: 6 }),
    { take: { oak_planks: 6 }, left: { oak_slab: 5 } });
  assert.deepEqual(uses("lectern", { oak_planks: 9, paper: 9, leather: 3 }),
    { take: { oak_planks: 9, paper: 9, leather: 3 }, left: { oak_slab: 2 } });
  assert.equal(uses("brewing_stand", { cobblestone: 64 }), null);
});

test("a recipe is added to the shared note once", () => {
  const { addRecipe } = crafting;
  const note = addRecipe("", "lectern");
  assert.equal(note, "lectern: 4 oak slab + 1 bookshelf.");
  assert.equal(addRecipe(note, "lectern"), null);
  assert.equal(addRecipe(note, "composter"), `${note} composter: 7 oak slab.`);
});
