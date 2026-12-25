// Cat friends: each NPC befriends one cat with fish, as a player does, and
// visits it later.
const { sleep, rcon } = require("../core");
const { uuidsOf } = require("../carts");
const { getContext } = require("../context");

const FISH = ["cod", "salmon"], MOST_FISH = 6;
const LOST_MS = 24 * 60 * 60 * 1000;   // unseen this long: find another
const wooed = new Set();   // cats that an NPC is feeding right now

const friendMethods = {
  // Goes to the NPC's cat friend, or befriends the nearest cat without an
  // owner. Returns how it went.
  async befriendCat() {
    const { state, saveState, team } = getContext(this);
    const friends = (state.cats ??= {}), friend = friends[this.name];
    this.busy = { label: "visiting the town's cats" };
    let result = "something went wrong";
    try {
      if (friend && await this.seen(friend)) {
        saveState();
        result = await this.petCat(friend.uuid);
      } else if (friend && Date.now() - friend.seen < LOST_MS) {
        result = "its cat is out of sight";
        await this.say("My cat is out exploring today.");
      } else {
        result = await this.findCatFriend(friends);
      }
      return result;
    } finally {
      this.busy = null;
      const { x, z } = this.bot.entity.position;
      team.addWork({ by: this.name, type: "leisure", x: Math.floor(x),
        z: Math.floor(z), label: `cats: ${result}`,
        status: this.cancel ? "stopped" : "done" });
    }
  },

  // Notes the time when a friend ({ uuid, seen }) is there. Returns whether
  // it is: a cat far from everyone is not loaded, and not lost.
  async seen(friend) {
    if (!(await getContext(this).animals.readOne(friend.uuid))) return false;
    friend.seen = Date.now();
    return true;
  },

  // Befriends the nearest cat that nobody has or is after, and notes it in
  // friends. Returns how it went.
  async findCatFriend(friends) {
    const { animals, saveState } = getContext(this);
    const cat = await this.strayCat();
    if (!cat) {
      await this.say("Every cat I know has a friend already.");
      return "every cat has a friend";
    }
    let fish = null;
    try {
      fish = await this.fishForCats();
    } finally {
      if (!fish) wooed.delete(cat.uuid);   // others may bring some
    }
    if (!fish) {
      await this.say("The storehouse has no fish for a cat. I'll catch some!");
      return this.goFishing(1);
    }
    try {
      if (!(await this.feedUntilTame(cat.uuid, fish))) {
        if (!this.cancel) await this.say("No friend this time. Maybe later!");
        return "no cat was won over";
      }
      friends[this.name] = { uuid: cat.uuid, seen: Date.now() };
      saveState();
      animals.update(cat.uuid, { tame: true, ownerName: this.name });
      // no cart takes it along (lib/pets.js)
      await rcon(`team join npc_pets ${cat.uuid}`);
      await this.say(`${cat.name ?? "This cat"} and I are friends now!`);
      return "befriended a cat";
    } finally {
      wooed.delete(cat.uuid);
    }
  },

  // Returns the nearest known cat without an owner, or null, and keeps the
  // other NPCs from it (wooed). The list may be half an hour old: the cat
  // itself says whether it has an owner.
  async strayCat() {
    const { x, z } = this.bot.entity.position;
    const { animals } = getContext(this);
    const distance = ({ pos }) => Math.hypot(pos.x - x, pos.z - z);
    const cats = animals.list()
      .filter((animal) => animal.type === "cat" && !animal.tame && animal.pos)
      .sort((a, b) => distance(a) - distance(b));
    for (const cat of cats) {
      if (wooed.has(cat.uuid)) continue;
      wooed.add(cat.uuid);
      let free = false;
      try {
        const now = await animals.readOne(cat.uuid);
        free = Boolean(now && !now.owner);
      } finally {
        if (!free) wooed.delete(cat.uuid);
      }
      if (free) return cat;
    }
    return null;
  },

  // Takes fish out of the storehouse. Returns { item, count } or null.
  async fishForCats() {
    const { inventory } = getContext(this);
    for (const item of FISH) {
      const { taken } = await inventory.withdraw(item, MOST_FISH);
      if (taken) return { item, count: taken };
    }
    return null;
  },

  // Offers fish to the cat uuid until it has an owner or the fish is gone,
  // and brings the rest back. A cat runs from who runs: the NPC sneaks up.
  // Returns whether the cat is this NPC's now.
  async feedUntilTame(uuid, { item, count }) {
    const { animals, inventory } = getContext(this), { bot } = this;
    let left = count, owner = null, me;
    try {
      [me] = uuidsOf(await rcon(`data get entity ${this.name} UUID`));
      if (!me) return false;   // it could not tell whose the cat is
      await this.nearAnimal(uuid);
      await this.hold(item);
      while (left && !owner) {
        const cat = await this.nearAnimal(uuid, true);
        if (!cat) break;
        bot.useOn(cat);
        left--;
        await sleep(600);
        owner = (await animals.readOne(uuid))?.owner ?? null;
      }
    } finally {
      bot.setControlState("sneak", false);
      await this.hold("air");
      if (left) await inventory.deposit(`minecraft:${item}`, left);
    }
    if (owner !== me) return false;
    await this.hearts(uuid);
    return true;
  },

  // Walks to the animal uuid. With sneak it sneaks there, which only works
  // from nearby, and is still sneaking afterwards.
  // Returns the entity when it is within reach, else null.
  async nearAnimal(uuid, sneak = false) {
    const { animals } = getContext(this), { bot } = this;
    for (let attempt = 0; attempt < 3 && !this.cancel; attempt++) {
      const pos = (await animals.readOne(uuid))?.pos;
      if (!pos) return null;
      const target = { x: pos.x + 0.5, y: pos.y, z: pos.z + 0.5 };
      if (sneak) await this.sneakTo(target);
      else await this.walkRoute(target, { noPaths: true });
      const entity = Object.values(bot.entities)
        .find((other) => other.uuid === uuid);
      if (entity?.position.distanceTo(bot.entity.position) <= 3) {
        await bot.lookAt(entity.position.offset(0, 0.3, 0), true);
        return entity;
      }
    }
    return null;
  },

  // Sneaks to a position and is still sneaking afterwards. The pathfinder
  // lets go of every key when it starts, so the key is pressed again and
  // again.
  async sneakTo(target) {
    const press = () => this.bot.setControlState("sneak", true);
    const timer = setInterval(press, 50);
    try {
      await this.tryGoto(target, 1.5, 6000);
      press();
    } finally {
      clearInterval(timer);
    }
  },

  // Strokes the NPC's own cat. Returns whether it got there, as a text.
  async petCat(uuid) {
    if (!(await this.nearAnimal(uuid))) return "the cat was out of reach";
    this.bot.swingArm();
    await this.hearts(uuid);
    await this.say("Hello, my friend! Purr, purr...");
    return "visited its cat";
  },

  // Shows hearts above an animal.
  async hearts(uuid) {
    await rcon(`execute at ${uuid} run particle minecraft:heart ~ ~1 ~ `
      + "0.4 0.3 0.4 0 7");
  },
};

module.exports = { friendMethods };
