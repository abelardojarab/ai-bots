// The pantry: every NPC keeps food for up to a week at home, cooks there for
// the next day, takes its lunch and dinner along, and has guests to dinner.
const { log, rcon } = require("../core");
const { getContext } = require("../context");
const { parseItems } = require("../inventory");

// what a full pantry has: food for a week, with some for guests
const WEEK = { wheat: 24, potato: 18, cod: 7, beef: 7 };
const LOW = { wheat: 6, potato: 4 };   // two days: time to go shopping
const FAIR_SHARE = 4;       // take at most a quarter of what is in store
// what a dish is cooked from: [ingredient, how many]
const DISHES = { bread: ["wheat", 3], cooked_cod: ["cod", 1],
  cooked_beef: ["beef", 1], baked_potato: ["potato", 1] };
// the dishes for each meal of a day, in order of preference
const PLAN = { breakfast: ["bread", "baked_potato"],
  lunch: ["cooked_cod", "baked_potato", "bread"],
  dinner: ["cooked_beef", "baked_potato", "bread"] };
const NEAR_HOME = 40;       // blocks from which it goes home to eat
const VILLAGERS_NEAR = 48;  // a villager from farther away is not asked
const SOMETIMES = 1 / 3, ACCEPTS = 0.7;
const plain = (id) => id.replace("minecraft:", "");
const pretty = (id) => id.replace(/_/g, " ");
// Returns whether a dinner is over for its host, or its guest has eaten.
const isDone = ({ over, eaten }) => Boolean(over || eaten);

const pantryMethods = {
  // Where the food is at home: the barrel, or else the chest. Undefined
  // without one.
  pantryPos() {
    const { barrel, chest } = this.ownFurniture();
    return (barrel ?? chest)?.join(" ");
  },

  // Returns what the pantry of an NPC (this one unless given) has:
  // { item: count }, empty when its chunk is not loaded. Items with a name
  // or the like of their own are not food.
  async pantryFood(npc = this) {
    const at = npc.pantryPos(), food = {};
    if (!at) return food;
    for (const { id, count, components } of parseItems(
      await rcon(`data get block ${at} Items`))) {
      if (components) continue;
      food[plain(id)] = (food[plain(id)] ?? 0) + count;
    }
    return food;
  },

  // Changes how much of an item the pantry of npc has by count, which may be
  // negative. Returns whether it did: not without a pantry that the server
  // can read, without room, or without enough of it. Only when the server
  // refuses one of several slots may a part be done.
  async changePantry(item, count, npc = this) {
    const at = npc.pantryPos();
    if (!at) return false;
    const reply = String(await rcon(`data get block ${at} Items`));
    if (!/block data: \[/.test(reply)) return false;
    const items = parseItems(reply);
    const slots = items.filter(({ id, components }) =>
      plain(id) === item && !components);
    const have = slots.reduce((sum, slot) => sum + slot.count, 0);
    const want = have + count;
    if (want < 0) return false;
    const free = [...Array(27).keys()].filter((slot) =>
      !items.some((taken) => taken.slot === slot));
    const use = [...slots.map(({ slot }) => slot), ...free];
    if (want > use.length * 64) return false;
    let left = want;
    for (const [index, slot] of use.entries()) {
      if (!left && index >= slots.length) break;
      const here = Math.min(64, left);
      const done = await rcon(`item replace block ${at} container.${slot} `
        + `with ${here ? `minecraft:${item} ${here}` : "minecraft:air"}`);
      if (!/^Replaced/.test(done)) return false;
      left -= here;
    }
    return true;
  },

  // Puts food into the bag, not into the hand's slots, which hold() uses.
  // The server says what is free: the bot itself learns a moment later what
  // was packed just now. Returns whether there was room.
  async pack(item, count) {
    const reply = await rcon(`data get entity ${this.name} Inventory`);
    if (!/entity data: /.test(String(reply))) return false;
    const used = new Set(parseItems(reply).map((held) => held.slot - 9));
    const slot = [...Array(27).keys()].find((index) => !used.has(index));
    return slot !== undefined && /^Replaced/.test(await rcon(
      `item replace entity ${this.name} inventory.${slot} `
        + `with minecraft:${item} ${count}`));
  },

  // Takes count of an item out of the bag. Returns how many it
  // took out.
  async unpack(item, count) {
    const reply = await rcon(`clear ${this.name} minecraft:${item} ${count}`);
    return Number(String(reply).match(/^Removed (\d+)/)?.[1] ?? 0);
  },

  // Walks into its own house, or into the one of the NPC given. Says whether
  // there was a house to walk into.
  async goInsideHome(owner = this.name) {
    const inside = getContext(this).state.houses[owner]?.inside;
    if (!inside) return false;
    await this.walkRoute({ x: inside.x + 0.5, y: inside.y,
      z: inside.z + 0.5 }, { noPaths: true });
    return true;
  },

  isNearHome() {
    const { inside } = getContext(this).state.houses[this.name] ?? {};
    const { x, z } = this.bot.entity.position;
    return Boolean(inside)
      && Math.hypot(inside.x - x, inside.z - z) <= NEAR_HOME;
  },

  // Buys ingredients for up to a week at the storehouse and carries them
  // home, when the pantry has less than for two days. Ends at home. Returns
  // what it brought, or null.
  async shopForPantry() {
    const { inventory, state } = getContext(this);
    if (!state.houses[this.name]?.inside || !this.pantryPos()) return null;
    await this.goInsideHome();   // to look into the pantry
    const food = await this.pantryFood();
    const has = (item) => food[item] ?? 0;
    if (Object.entries(LOW).every(([item, least]) => has(item) >= least)) {
      return null;
    }
    this.busy = { label: "shopping for my pantry" };
    await inventory.refresh();
    const bought = {};
    const [x, y, z] = getContext(this).behaviors.workshop.crafting_table;
    await this.walkRoute({ x: x + 0.5, y, z: z + 1.5 }, { noPaths: true });
    await this.emptyBag();
    for (const [item, full] of Object.entries(WEEK)) {
      if (this.cancel) break;
      const count = Math.min(full - has(item),
        Math.floor(inventory.count(item) / FAIR_SHARE));
      if (count <= 0) continue;
      const { taken } = await inventory.withdraw(item, count);
      if (!taken) continue;
      if (await this.pack(item, taken)) bought[item] = taken;
      else await inventory.deposit(`minecraft:${item}`, taken);
    }
    await this.goInsideHome();
    for (const item of Object.keys(bought)) {
      const carried = await this.unpack(item, bought[item]);
      bought[item] = carried;
      if (carried && await this.changePantry(item, carried)) continue;
      if (carried) await inventory.deposit(`minecraft:${item}`, carried);
      delete bought[item];
    }
    const list = Object.entries(bought)
      .map(([item, count]) => `${count} ${pretty(item)}`).join(", ");
    return list ? `brought home ${list} for the week` : null;
  },

  // Cooks at home what is missing for the next three meals, and more when a
  // guest comes: to tonight's dinner, or after dinner (tomorrow) to the
  // next. Returns what it did, or null.
  async cookAhead(tomorrow = false) {
    if (!getContext(this).state.houses[this.name]?.inside
      || !this.pantryPos()) return null;
    await this.goInsideHome();
    this.busy = { label: "cooking for tomorrow" };
    const food = await this.pantryFood(), cook = {};
    // Sets a dish aside: one that is there already, or else one it has the
    // ingredients for. Returns whether there was one.
    const plan = (dishes) => {
      const ready = dishes.find((dish) => food[dish] > 0);
      if (ready) { food[ready]--; return true; }
      const dish = dishes.find((name) =>
        (food[DISHES[name][0]] ?? 0) >= DISHES[name][1]);
      if (!dish) return false;
      const [ingredient, count] = DISHES[dish];
      food[ingredient] -= count;
      cook[dish] = (cook[dish] ?? 0) + 1;
      return true;
    };
    Object.values(PLAN).forEach(plan);
    const canShare = PLAN.dinner.some((dish) => food[dish] > 0
      || (food[DISHES[dish][0]] ?? 0) >= DISHES[dish][1]);
    const guest = canShare ? this.inviteSomeone(tomorrow) : null;
    if (guest) plan(PLAN.dinner);
    if (!Object.keys(cook).length) return null;
    await this.workAt(this.workshopFor("bread", false), 6);
    if (this.cancel) return null;
    const cooked = [];
    for (const [dish, count] of Object.entries(cook)) {
      const [ingredient, each] = DISHES[dish];
      if (!await this.changePantry(ingredient, -each * count)) continue;
      if (await this.changePantry(dish, count)) {
        cooked.push(`${count} ${pretty(dish)}`);
      } else await this.changePantry(ingredient, each * count);
    }
    return cooked.length ? `cooked ${cooked.join(", ")} for tomorrow`
      + (guest ? `, also for ${guest.name}` : "") : null;
  },

  // Sometimes picks a guest: another NPC, or a villager who lives near.
  // state.dinners has tonight's guest of each host, state.invitations those
  // for tomorrow, until somebody's breakfast (startDay). Returns the guest
  // of that dinner, { name } and for a villager uuid, or null: also when
  // tonight's dinner is over.
  inviteSomeone(tomorrow = false, random = Math.random) {
    const { state, team, villagers, saveState } = getContext(this);
    const list = tomorrow ? "invitations" : "dinners";
    const dinners = (state[list] ??= {});
    const guest = dinners[this.name];
    if (guest) return isDone(guest) ? null : guest;
    const asked = new Set(Object.values(dinners).map(({ name }) => name));
    // one who is a guest itself has no guests
    if (asked.has(this.name) || random() >= SOMETIMES) return null;
    const { inside } = state.houses[this.name];
    const npcs = team.online().filter(({ name }) => name !== this.name
      && !dinners[name] && !asked.has(name)).map(({ name }) => ({ name }));
    const near = villagers.list()
      .filter(({ home, isBaby, name }) => home && !isBaby && !asked.has(name)
        && Math.hypot(home.x - inside.x, home.z - inside.z)
          <= VILLAGERS_NEAR).map(({ name, uuid }) => ({ name, uuid }));
    const kind = npcs.length && random() < 0.5 ? npcs : near;
    if (!kind.length) return null;
    dinners[this.name] = kind[Math.floor(random() * kind.length)];
    saveState();
    return dinners[this.name];
  },

  // The first breakfast of a day makes last evening's invitations today's
  // dinners. An older one that is not done yet stays, unless its host or
  // guest is in one of those.
  startDay() {
    const { state, saveState } = getContext(this);
    const next = state.invitations ?? {};
    const busy = new Set(Object.entries(next)
      .flatMap(([host, { name }]) => [host, name]));
    const open = Object.entries(state.dinners ?? {}).filter(([host, guest]) =>
      !isDone(guest) && !busy.has(host) && !busy.has(guest.name));
    state.dinners = { ...Object.fromEntries(open), ...next };
    state.invitations = {};
    saveState();
  },

  // Returns the name of the NPC that has this one to dinner tonight, or
  // undefined. Not once it has eaten there.
  hostTonight() {
    return Object.entries(getContext(this).state.dinners ?? {})
      .find(([, guest]) => guest.name === this.name && !guest.eaten)?.[0];
  },

  // Takes lunch along, and dinner when it neither has guests nor is one,
  // unless it would rather come home for them. Returns what it took, or
  // null.
  async packMeals(random = Math.random) {
    if (random() < SOMETIMES) return null;
    const { dinners } = getContext(this).state;
    const food = await this.pantryFood(), packed = [];
    for (const meal of dinners?.[this.name] || this.hostTonight()
      ? ["lunch"] : ["lunch", "dinner"]) {
      const dish = PLAN[meal].find((name) => food[name] > 0);
      if (!dish || !await this.changePantry(dish, -1)) continue;
      food[dish]--;
      if (await this.pack(dish, 1)) packed.push(pretty(dish));
      else await this.changePantry(dish, 1);
    }
    return packed.length ? `took ${packed.join(" and ")} along` : null;
  },

  // Where to eat a meal, and from whose food: { take(dish), back(dish) }.
  // A guest goes to its host, a host goes home. What it carries comes first;
  // without that it goes home if that is near and has a dish of the menu.
  // Null means the storehouse.
  async mealPlace(name, menu) {
    const { state, team, saveState } = getContext(this);
    const from = (npc) => ({
      take: (dish) => npc.changePantry(dish, -1),
      back: (dish) => npc.changePantry(dish, 1) });
    const hostName = name === "dinner" ? this.hostTonight() : undefined;
    const host = hostName && team.get(hostName);
    if (host && await this.goInsideHome(hostName)) {
      await this.say(`Thank you for having me, ${hostName}!`);
      state.dinners[hostName].eaten = true;
      saveState();
      return from(host);
    }
    const dinner = state.dinners?.[this.name];
    const hosting = name === "dinner" && dinner && !dinner.over;
    if (hosting) await this.goInsideHome();
    const carried = this.bot.inventory.items().map((item) => item.name);
    if (menu.some((dish) => carried.includes(dish))) {
      return { take: async (dish) => await this.unpack(dish, 1) === 1,
        back: (dish) => this.pack(dish, 1) };
    }
    if (!this.isNearHome()) return null;
    const food = await this.pantryFood();
    if (!menu.some((dish) => food[dish] > 0)) return null;
    if (!hosting) await this.goInsideHome();
    return from(this);
  },

  // Has the villager it invited over for dinner, if there is one and it
  // accepts. It eats a dish from the pantry and goes back where it was.
  // Returns how it went, or null.
  async hostVillager(random = Math.random) {
    const { state, saveState } = getContext(this);
    const guest = state.dinners?.[this.name];
    if (!guest?.uuid) return null;
    delete state.dinners[this.name];
    saveState();
    // a villager that cannot be found, or that the dice keep home, is not
    // asked: a villager does not answer in chat, so the host would be
    // speaking both parts
    const place = await rcon(`data get entity ${guest.uuid} Pos`);
    const was = String(place)
      .match(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/);
    if (!was) return `${guest.name} was not at home`;
    if (random() >= ACCEPTS) return `${guest.name} could not come to dinner`;
    await this.say(`${guest.name}, would you like to have dinner with me?`);
    const { inside } = state.houses[this.name];
    const food = await this.pantryFood();
    const dish = PLAN.dinner.find((name) => food[name] > 0);
    if (!dish || !await this.changePantry(dish, -1)) {
      return `had nothing left for ${guest.name}`;
    }
    try {
      await rcon(`tp ${guest.uuid} ${inside.x + 0.5} ${inside.y} `
        + `${inside.z + 0.5}`);
      await this.workAt({ pos: [inside.x, inside.y, inside.z],
        sound: "minecraft:entity.generic.eat" }, 8);
      await rcon(`execute at ${guest.uuid} run particle minecraft:heart `
        + "~ ~2 ~ 0.4 0.3 0.4 0 5");
    } catch (error) {
      await this.changePantry(dish, 1);
      throw error;
    } finally {
      await rcon(`tp ${guest.uuid} ${was.slice(1).join(" ")}`);
    }
    await this.say(`Thank you for coming, ${guest.name}!`);
    return `had ${guest.name} over for ${pretty(dish)}`;
  },

  // What follows a meal: packs after breakfast; cooks for the next day after
  // the meal it picked this morning; shops after dinner. Returns what it
  // did, joined, or null.
  async keepPantry(meal, random = Math.random) {
    const { state, saveState } = getContext(this);
    const home = state.houses[this.name];
    if (!home?.inside || !this.pantryPos()) return null;
    const did = [];
    try {
      if (meal === "breakfast") {
        home.cooksAfter = ["breakfast", "lunch", "dinner"][
          Math.floor(random() * 3)];
        this.startDay();
        if (this.isNearHome()) did.push(await this.packMeals());
      }
      if (meal === "dinner") {
        did.push(await this.hostVillager());
        const guest = state.dinners?.[this.name];
        if (guest) guest.over = true;   // one who is late still finds it
        saveState();
        if (!this.cancel) did.push(await this.shopForPantry());
      }
      if (!this.cancel && meal === (home.cooksAfter ?? "dinner")) {
        did.push(await this.cookAhead(meal === "dinner"));
      }
    } catch (error) {
      log(this.name, "pantry:", error.message);
    }
    return did.filter(Boolean).join("; ") || null;
  },

  // Returns in words how this NPC lives with its food, "" without a pantry.
  pantryText() {
    const at = this.pantryPos();
    if (!at) return "";
    const guest = getContext(this).state.dinners?.[this.name];
    return `Your pantry is at ${at} in your house: you shop for a week at the `
      + "storehouse, cook at home for the next day, and carry your lunch and "
      + `dinner or go home for them.${guest && !isDone(guest)
        ? ` ${guest.name} is invited to your dinner tonight.` : ""}`;
  },
};

module.exports = { pantryMethods };
