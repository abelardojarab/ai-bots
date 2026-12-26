// How an NPC speaks: to the players in the chat, or into the routine log.
const { log, rcon, sleep } = require("../core");
const { getContext } = require("../context");
const { isPlayer } = require("../approval");

// what an NPC does by itself that is for the players
const FOR_PLAYERS = new Set(["news", "review", "social"]);
const CHAT_LENGTH = 230;   // the server takes 256 characters a line
// answers that need no name in front
const FOR_ALL = new RegExp("^((everyone|everybody|team|all|both)\\b"
  + "|Town check|Stock:|Recent|Wolf Ridge Gazette|We're on the pitch|Beds:)",
"i");

const speechMethods = {
  // Returns whether what this NPC says now is a routine report. While it
  // answers somebody: unless that is a player. Else: when it is at work, not
  // on one of FOR_PLAYERS, and no player asked for that work.
  isRoutine() {
    const { team } = getContext(), { current } = this;
    const isNpc = (name) => team.isNpc(name);
    if (this.speakingTo) return !isPlayer(this.speakingTo, isNpc);
    if (!current || FOR_PLAYERS.has(current.type)) return false;
    return !isPlayer(current.player, isNpc);
  },

  // Says text in the chat, or only writes it to the routine log when it is
  // routine. The other NPCs know it either way, from the shared chat log.
  async say(text, { routine = this.isRoutine() } = {}) {
    const { team, chatlog, routineLog } = getContext();
    let clean = text.replace(/\s+/g, " ").replace(/^\/+/, "").trim();
    const { speakingTo } = this;
    if (speakingTo && !new RegExp(`\\b${speakingTo}\\b`, "i").test(clean)
      && !FOR_ALL.test(clean) && !team.get(clean.match(/^\w+/)?.[0])) {
      clean = `${speakingTo}, ${clean}`;
    }
    const time = new Date().toISOString().slice(11, 16);
    this.recent = [...(this.recent ?? []), `${time} ${clean.slice(0, 160)}`]
      .slice(-8);
    chatlog?.add(this.name, clean, "npc");
    if (routine) {
      try { routineLog.add(this.name, clean); } catch (error) {
        log(this.name, "routine log failed:", error.message);
      }
      return;
    }
    const position = this.bot.entity?.position;
    if (position) {
      const { x, y, z } = position;
      await rcon("playsound minecraft:entity.villager.ambient player @a "
        + `${[x, y, z].map((number) => number.toFixed(1)).join(" ")} `
        + `1 ${this.cfg.pitch}`);
    }
    for (let i = 0; i < clean.length; i += CHAT_LENGTH) {
      this.bot.chat(clean.slice(i, i + CHAT_LENGTH));
      await sleep(400);
    }
  },
};

// Has npc say why it cannot do a job, or what it must know first. Returns
// { refused } with the text: runTask() then logs that nothing was done.
async function refuse(npc, text) {
  await npc.say(text);
  return { refused: text };
}

module.exports = { speechMethods, refuse };
