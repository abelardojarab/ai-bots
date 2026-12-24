// The library floors' librarians (lib/libraryfloors.js) talk to the
// players near them: now and then a greeting about their floor's topic,
// and an answer from an NPC's model when a player near one says
// something in chat. Modelled on News.gossipTick (lib/news.js).
const { log, rcon, chatLLM } = require("./core");
const { floorsOf, floorAt } = require("./libraryfloors");

const GREET_RANGE = 4;
const HEAR_RANGE = 5;
// a player hears the same librarian's greeting at most this often
const GREET_MS = 3 * 60000;
// the same chat line reaches every NPC: it is answered once
const ECHO_MS = 6000;
// LLM calls the librarians start in any minute, all together
const PER_MINUTE = 6;
const OPENERS = ["Hello there!", "Good day!", "Greetings!", "Ah, a visitor!"];

// Returns text on one line, without the quotes and backslashes the
// model sometimes adds.
const clean = (text) => String(text ?? "").replace(/["\\\n\r]/g, " ")
  .replace(/\s+/g, " ").trim();

// Returns true when key was not marked in the last ms, and marks it now.
// Forgets the marks older than ms, so marks holds only recent keys.
function due(marks, key, now, ms) {
  for (const [old, at] of marks) if (now - at >= ms) marks.delete(old);
  if (marks.has(key)) return false;
  marks.set(key, now);
  return true;
}

// Returns the first of keepers (registry entries) named in names
// (nearest first), or null.
function keeperAmong(names, keepers) {
  for (const name of names) {
    const keeper = keepers.find((each) => each.name === name);
    if (keeper) return keeper;
  }
  return null;
}

const greeting = (floor, index) => `${OPENERS[index % OPENERS.length]} `
  + `Welcome to the ${floor.name} floor. Ask me about ${floor.topic}!`;

// Builds the system prompt for a librarian's answer: who it is, its
// floor in the tower called title, and a few city facts. Kept small: it
// runs on every answer.
function prompt(keeper, floor, title, facts) {
  return [
    // the top floor may share the tower's name: say it once
    floor.name === title
      ? `You are ${keeper.name}, the librarian of the ${title} of Wolf Ridge,`
      : `You are ${keeper.name}, the librarian of the ${floor.name} floor in`
        + ` the ${title} of Wolf Ridge,`,
    "a Minecraft city.",
    `Your floor's topic: ${floor.topic}.`,
    floor.city ? `In the city it relates to ${floor.city}.` : "",
    "A player standing by you speaks to you. Answer kindly about your",
    "topic or the city in at most 2 short sentences, plain text.",
    "Do not invent places or events of the city; these are the facts:",
    facts,
  ].filter(Boolean).join(" ");
}

// Returns the answer as said in the game: its first two sentences, at
// most 240 characters, on one line.
function shortAnswer(text) {
  const line = clean(text);
  const two = line.match(/^(.*?[.!?])(\s+.*?[.!?])?(\s|$)/)?.[0] ?? line;
  return two.trim().slice(0, 240);
}

// Allows at most one call in flight per librarian, and perMinute calls
// in any minute in all.
class Gate {
  constructor(perMinute) {
    this.perMinute = perMinute;
    this.busy = new Set();
    this.starts = [];
  }
  // Returns true, and counts the call, when who may start one now.
  start(who, now) {
    this.starts = this.starts.filter((at) => now - at < 60000);
    if (this.busy.has(who) || this.starts.length >= this.perMinute) {
      return false;
    }
    this.busy.add(who);
    this.starts.push(now);
    return true;
  }
  done(who) { this.busy.delete(who); }
}

class Librarians {
  constructor(context) {
    this.context = context;
    this.greeted = new Map();
    this.heardAt = new Map();
    this.gate = new Gate(PER_MINUTE);
  }

  // Returns where player stands, as an online NPC's bot sees it, or
  // null when no bot sees the player.
  where(player) {
    for (const member of this.context.team.online()) {
      const position = member.bot?.players?.[player]?.entity?.position;
      if (position) return position;
    }
    return null;
  }

  // Returns the keeper of the floor player stands on, when it is within
  // range of the player, with that floor: { keeper, floor }, or null.
  // Asks the server only when the player is seen on a library floor that
  // a villager keeps, so a keeper on the floor above or below never
  // answers.
  // wanted(keeper) leaves out the keepers that may not speak now.
  async near(player, range, wanted = () => true) {
    const { behaviors, areas, villagers } = this.context;
    const library = floorsOf(behaviors.libraryFloors, areas());
    const here = library && floorAt(library, this.where(player));
    const keepers = here ? villagers.list()
      .filter((each) => each.floor === here && wanted(each)) : [];
    if (!keepers.length) return null;
    const reply = await rcon(`execute at ${player} as `
      + `@e[type=minecraft:villager,distance=..${range},sort=nearest] `
      + "run data get entity @s CustomName");
    const names = [...String(reply)
      .matchAll(/entity data: "([^"]+)"/g)].map((match) => match[1]);
    const keeper = keeperAmong(names, keepers);
    return keeper ? { keeper,
      floor: library.floors.find((each) => each.key === here) } : null;
  }

  // Sends text to player only, as said by the librarian keeper.
  async say(player, keeper, text) {
    const message = ["", { text: `<${clean(keeper.name)} the librarian> `,
      color: "green" }, { text: clean(text) }];
    await rcon(`tellraw ${player} ${JSON.stringify(message)}`);
  }

  // Greets each player near a floor's librarian with its floor's name
  // and topic, by the same librarian at most every GREET_MS.
  async greetTick(now = Date.now()) {
    // a keeper that greeted the player lately is not looked for
    const rested = (human, keeper) => now
      - (this.greeted.get(`${human}|${keeper.name}`) ?? -Infinity)
      >= GREET_MS;
    for (const human of this.context.team.humans()) {
      const near = await this.near(human, GREET_RANGE,
        (keeper) => rested(human, keeper));
      if (!near) continue;
      // marks the greeting, and forgets the marks past the cooldown
      due(this.greeted, `${human}|${near.keeper.name}`, now, GREET_MS);
      await this.say(human, near.keeper,
        greeting(near.floor, Math.floor(now / 1000)));
    }
  }

  // Answers a chat line from player with the floor librarian near the
  // player, unless the line is for the NPCs (toNpcs). Every NPC hears the
  // line; it is answered once.
  async heard(player, message, toNpcs, now = Date.now()) {
    if (toNpcs) return;
    if (!due(this.heardAt, `${player}|${message}`, now, ECHO_MS)) return;
    const npc = this.context.team.online()
      .find((member) => !member.cfg.paid && member.cfg.llm);
    if (!npc) return;
    const near = await this.near(player, HEAR_RANGE);
    if (!near || !this.gate.start(near.keeper.name, now)) return;
    const { keeper, floor } = near;
    try {
      const { behaviors } = this.context;
      const area = behaviors.libraryFloors.area;
      const title = behaviors.signposts?.names?.[area] ?? area;
      const system = prompt(keeper, floor, title, this.facts());
      const text = await chatLLM(npc.cfg.llm, system, `${player}: ${message}`,
        { maxTokens: 200, timeoutMs: 30000 });
      const answer = shortAnswer(text);
      if (!answer) return;
      await this.say(player, keeper, answer);
      this.context.chatlog?.add(keeper.name, answer, "npc");
    } catch (error) {
      log("librarians", `${keeper.name} could not answer:`, error.message);
    } finally {
      this.gate.done(keeper.name);
    }
  }

  // Collects a few city facts for the prompt: the main places, the
  // Gazette's headline and the last few jobs done.
  facts() {
    const { behaviors, news, team } = this.context;
    const latest = news?.latest();
    return [
      `Main places: ${(behaviors.mainPlaces ?? []).join(", ")}.`,
      latest ? `Latest Gazette headline: ${latest.headline}.` : "",
      `Recent work: ${team.recentWork(5) || "none"}.`,
    ].filter(Boolean).join(" ").slice(0, 1200);
  }
}

module.exports = { Librarians, Gate, due, keeperAmong, prompt, shortAnswer };
