// The NPCs' three meals a day, from what they cooked at home (pantry.js) or
// from the storehouse. Who finds little of a food there gets more after the
// meal, except a paid NPC: bakes, milks, fishes or cooks.
const { log, sleep } = require("../core");
const { getContext } = require("../context");
const { fishedLately } = require("./chores");

// from and to in day ticks; the menu's dishes in order of preference
const MEALS = [
  { name: "breakfast", from: 0, to: 3000,
    menu: ["bread", "baked_potato", "apple"], drink: "milk_bucket" },
  { name: "lunch", from: 5500, to: 8000,
    menu: ["cooked_cod", "baked_potato", "bread"] },
  { name: "dinner", from: 10500, to: 12500,
    menu: ["cooked_salmon", "cooked_beef", "pumpkin_pie", "baked_potato",
      "bread"], together: true }];
const TABLE_BLOCKS = 60;   // who is farther from the tables eats where it is

// what to keep in store: [food, at least, the method that gets more]
const STOCK = [["milk_bucket", 6, "milkCows"], ["bread", 16, "bake"],
  ["cod", 16, "goFishing"], ["cooked_cod", 16, "cookFish"],
  ["cooked_salmon", 8, "cookFish"]];

// Returns the meal at a time of the day (ticks), or undefined between the
// meals and when the time is unknown (null).
const mealAt = (time) => (time === null ? undefined
  : MEALS.find(({ from, to }) => time >= from && time < to));

const mealMethods = {
  // Eats a meal (a text with its name): its own food where mealPlace()
  // says, or else the storehouse's, for dinner at the restaurant's tables if
  // they are near. Then sees to its pantry, or restocks the storehouse
  // with one food that is short, unless a player calls it away. Returns what
  // it had or that it was called away before it ate, or asks which meal
  // when the text names none.
  async eatMeal(text) {
    const { inventory, team } = getContext(this);
    const meal = MEALS.find(({ name: wanted }) =>
      String(text).toLowerCase().includes(wanted));
    if (!meal) return this.say("Breakfast, lunch or dinner?");
    const { name, menu, drink, together } = meal;
    this.busy = { label: `having ${name}` };
    try {
      const own = await this.mealPlace(name, menu);
      if (together && !own) await this.goToTable();
      if (this.cancel) return `was called away from ${name}`;
      let dish = null;
      for (const source of own ? [own, undefined] : [undefined]) {
        for (const food of menu) {
          if (dish || !await this.eat(food, source)) continue;
          dish = food;
        }
      }
      if (drink && await this.eat(drink)) {
        await inventory.deposit("minecraft:bucket", 1);
      }
      const eaten = dish ? `had ${dish.replace(/_/g, " ")} for ${name}`
        : `found nothing to eat for ${name}`;
      log(this.name, eaten);
      if (this.cancel) return eaten;
      // the paid NPC sees to its own pantry only
      const chore = await this.keepPantry(name)
        ?? (this.cfg?.paid ? null : await this.restock());
      if (chore) {
        team.addWork({ by: this.name, type: "food", status: "done",
          label: `${eaten}; ${chore}` });
      }
      return eaten;
    } finally {
      this.busy = null;
    }
  },

  // Walks to one of the restaurant's tables unless they are far.
  async goToTable() {
    const { restaurant } = getContext(this).behaviors;
    const { x, z } = this.bot.entity.position;
    const near = (restaurant?.hangoutSpots ?? []).filter((spot) =>
      Math.hypot(spot.x - x, spot.z - z) <= TABLE_BLOCKS);
    if (!near.length) return;
    const table = near[Math.floor(Math.random() * near.length)];
    await this.walkRoute({ x: table.x + 0.5, y: table.y, z: table.z + 0.5 },
      { noPaths: true });
  },

  // Eats or drinks one food from source, the storehouse unless given:
  // { take(food), back(food) }, take tells whether it had some. Returns
  // whether it did.
  async eat(food, source) {
    const { inventory } = getContext(this);
    const { take, back } = source ?? {
      take: async () => (await inventory.withdraw(food, 1)).taken === 1,
      back: () => inventory.deposit(`minecraft:${food}`, 1) };
    if (!await take(food)) return false;
    try {
      await this.hold(food);
      await sleep(600);   // until the bot has it in its hand
      await this.bot.consume();
      return true;
    } catch (error) {
      log(this.name, `could not eat ${food}:`, error.message);
      await back(food);
      return false;
    } finally {
      await this.hold("air");
    }
  },

  // Gets more of the first food that is short and that nobody got
  // in the last 20 minutes. Returns what it did, or null.
  async restock() {
    const { inventory, state } = getContext(this);
    await inventory.refresh();
    const getting = (state.restocking ??= {});
    for (const [food, least, method] of STOCK) {
      if (inventory.count(food) >= least) continue;
      if (Date.now() - (getting[method] ?? 0) < 20 * 60000) continue;
      if (method === "goFishing" && fishedLately(state)) continue;
      getting[method] = Date.now();
      this.busy = { label: "restocking the storehouse" };
      const result = await this[method]();
      return `${food} was short: ${typeof result === "number"
        ? `got ${result}` : result}`;
    }
    return null;
  },

  // Cooks up to 8 raw fish of each kind from the storehouse. Returns what
  // it did.
  async cookFish() {
    const { inventory } = getContext(this);
    let cooked = 0;
    for (const fish of ["cod", "salmon"]) {
      const { taken } = await inventory.withdraw(fish, 8);
      if (!taken) continue;
      let result = fish;   // goes back raw when it is not done
      try {
        await this.workAt(this.workshopFor("cooked_cod", false), 5);
        if (!this.cancel) result = `cooked_${fish}`;
      } finally {
        await inventory.deposit(`minecraft:${result}`, taken);
      }
      if (this.cancel) break;
      cooked += taken;
    }
    return cooked ? `cooked ${cooked} fish` : "no fish to cook";
  },
};

module.exports = { mealMethods, mealAt };
