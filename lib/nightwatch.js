// How many players must sleep to skip the night. The NPCs go to bed early
// and are half of the players or more, so the night was over in seconds
// for a player who wanted to be up. Now it lasts while one of them is awake.
const { log } = require("./core");
const { MCP_BOT } = require("./operators");

const RULE = "players_sleeping_percentage";
const EVERYONE = 100;  // a player is awake: the NPCs cannot skip the night
const ANYONE = 1;      // all players sleep: do not wait for an NPC still up
const NPCS_ONLY = 50;  // no player is here

class NightWatch {
  constructor(rcon) {
    this.rcon = rcon;
    this.share = null;  // the rule as last set
  }

  // Sets the rule for humans, the names of the players online. Run it
  // often: a player in bed waits for the next run. Throws, and leaves the
  // rule, when a reply is not one it knows.
  async tick(humans) {
    let here = 0, awake = false;
    for (const name of humans) {
      // It never sleeps. It is in humans because NPCs come to the players
      // there, and it may ask them to.
      if (name === MCP_BOT) continue;
      const reply = await this.rcon(`data get entity ${name} SleepTimer`);
      if (reply === "No entity was found") continue;  // has just left
      const timer = reply?.match(/entity data: (\d+)s/);
      if (!timer) throw new Error(`sleep of ${name}: ${reply}`);
      here++;
      awake ||= timer[1] === "0";
    }
    const share = awake ? EVERYONE : here ? ANYONE : NPCS_ONLY;
    if (share === this.share) return;
    const reply = await this.rcon(`gamerule ${RULE} ${share}`);
    if (!reply?.endsWith(`: ${share}`)) throw new Error(`${RULE}: ${reply}`);
    this.share = share;
    log("nights", `${share}% of the players must sleep to skip the night`);
  }
}

module.exports = { NightWatch };
