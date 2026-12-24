// Which players an NPC goes to welcome: those who came to the server, or
// came back after AWAY_MS. When each was last there is in state.visitors.
const { isOperator } = require("./operators");

const MINUTE_MS = 60000;
const AWAY_MS = 30 * MINUTE_MS;
const WAIT_MS = 10 * MINUTE_MS;   // so long after coming a welcome still fits
const SAVE_MS = 5 * MINUTE_MS;

class Welcome {
  // context: state, saveState, behaviors
  constructor(context) {
    this.context = context;
    this.waiting = new Map();   // player -> { first, since }
    this.saved = 0;
  }

  // Notes who is online: humans, their names. Run it often: a player it did
  // not see for AWAY_MS was away.
  note(humans, now = Date.now()) {
    const seen = (this.context.state.visitors ??= {});
    let arrived = false;
    for (const player of humans) {
      const last = seen[player];
      seen[player] = now;
      if (now - last < AWAY_MS) continue;
      // those on the list of operators are at home here
      const first = last === undefined
        && !isOperator(this.context.behaviors, player);
      this.waiting.set(player, { first, since: now });
      arrived = true;
    }
    for (const [player, { since }] of this.waiting) {
      if (!humans.includes(player) || now - since > WAIT_MS) {
        this.waiting.delete(player);
      }
    }
    if (arrived || (humans.length && now - this.saved > SAVE_MS)) {
      this.saved = now;
      this.context.saveState();
    }
  }

  // Returns the next player to welcome, who is then taken for welcomed, as
  // { player, first } (first: never seen before, and no operator); null when
  // there is none.
  next() {
    const [entry] = this.waiting;
    if (!entry) return null;
    const [player, { first }] = entry;
    this.waiting.delete(player);
    return { player, first };
  }
}

// Returns whom of npcs to send: a free one, else one on its own agenda,
// which can wait; no paid one. Undefined when all are busy.
function host(npcs) {
  const able = npcs.filter((npc) => npc.bot?.entity && !npc.cfg.paid
    && !npc.playing && !npc.sleepingNow);
  return able.find((npc) => !npc.running)
    ?? able.find((npc) => npc.current?.agenda);
}

// Returns what name says to a player it welcomes.
function greeting(name, { player, first }) {
  return first
    ? `Welcome to Wolf Ridge, ${player}! I'm ${name}, one of those who `
      + "look after the town. Have a look around, and say my name if you "
      + "want to talk!"
    : `Welcome back, ${player}! Good to see you again.`;
}

module.exports = { Welcome, host, greeting };
