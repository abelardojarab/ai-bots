// Guards the names that have power, the operators' and the Minecraft MCP's:
// the server runs in offline mode, so a Java client can take any name. The
// MCP and the humans, who all play on Bedrock, come in through ViaProxy,
// which only this machine and the stack can reach, so a guarded name that
// logs in from another address is kicked. When the two addresses cannot be
// compared, only the MCP's player is; an operator is let in and logged. It
// reads the server's log, needs log-ips=true in server.properties, and works
// only while ai-bots runs.
const { MCP_BOT, isOperator } = require("./operators");

const LINE = "^\\[\\d\\d:\\d\\d:\\d\\d\\] \\[Server thread/INFO\\]: (\\w+)";
const LOGIN = new RegExp(`${LINE}\\[(.*)\\] logged in`);
const JOINED = new RegExp(`${LINE} joined the game$`);

// "/172.19.0.17:58910" -> "172.19.0.17"; "/[fd00::5]:1" -> "fd00::5";
// anything else -> null
function loginAddress(peer) {
  const match = peer.match(/^\/(?:\[([0-9a-fA-F:.]+)\]|([0-9.]+)):\d+$/);
  return match ? (match[1] ?? match[2]) : null;
}

class LoginGuard {
  // viaProxy() resolves to ViaProxy's address or null; kick(name, why)
  // throws the player out.
  constructor({ behaviors, viaProxy, kick, log }) {
    Object.assign(this, { behaviors, viaProxy, kick, log });
    this.mcpVerified = false;
    this.last = Promise.resolve();
  }

  // Checks new lines of the server's log, after the ones given before: a
  // join is judged by the login just before it. A line that fails is logged,
  // and the next ones are still checked.
  read(text) {
    this.last = this.last.then(async () => {
      for (const line of text.split("\n")) {
        await this.check(line).catch((error) =>
          this.log("guard", `failed on "${line}": ${error?.message}`));
      }
    });
    return this.last;
  }

  // Kicks the player that one line of the log is about, if it has to.
  async check(line) {
    // a join of the MCP's player with no verified login just before it (the
    // login line's wording changed)
    if (line.match(JOINED)?.[1] === MCP_BOT) {
      if (!this.mcpVerified) {
        await this.kick(MCP_BOT, "joined without a login from ViaProxy");
      }
      this.mcpVerified = false;
      return;
    }
    const [, name, peer] = line.match(LOGIN) ?? [];
    const mcp = name === MCP_BOT;
    if (!mcp && !isOperator(this.behaviors, name)) return;
    const from = loginAddress(peer), via = await this.viaProxy();
    const verified = from !== null && from === via;
    if (mcp) this.mcpVerified = verified;
    if (verified) {
      this.log("guard", `${name} logged in through ViaProxy (${via})`);
      return;
    }
    const why = `logged in from ${from ?? `unreadable "${peer}"`}, `
      + `not ViaProxy (${via ?? "unresolved"})`;
    // An address that cannot be read or compared keeps the MCP's player out,
    // but not the family: a new log format must not lock them out.
    if (mcp || (from !== null && via !== null)) await this.kick(name, why);
    else this.log("guard", `could not check ${name}: ${why}`);
  }
}

module.exports = { LoginGuard };
