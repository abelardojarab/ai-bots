// Who is kicked for logging in with a name that has power.
const test = require("node:test"), assert = require("node:assert/strict");
const { LoginGuard } = require("../lib/loginguard");

// Feeds the texts to a guard; returns the names it kicked, in order. What it
// logs is added to logged.
async function kicked(texts, via = "10.0.0.2", logged = []) {
  const names = [];
  const guard = new LoginGuard({ log: (_, line) => logged.push(line),
    behaviors: { humans: { operators: ["Abe"] } },
    // slow, so that a later line would overtake it
    viaProxy: () => new Promise((done) => setTimeout(done, 5, via)),
    kick: async (name) => names.push(name) });
  await Promise.all(texts.map((text) => guard.read(text)));
  return names;
}
const at = "[10:00:00] [Server thread/INFO]: ";
const login = (name, peer) =>
  `${at}${name}[${peer}] logged in with entity id 7 at (0.0, 70.0, 0.0)`;
const VIA = "/10.0.0.2:5000", OTHER = "/192.168.3.9:5000";

test("a name with power is kicked when it does not come from ViaProxy",
  async () => {
    assert.deepEqual(await kicked([login("Abe", OTHER),
      login("Abe", "/[fd00::5]:1"), login("BotBuilder", OTHER)]),
    ["Abe", "Abe", "BotBuilder"]);
    assert.deepEqual(await kicked([login("Abe", VIA), login("Guest", OTHER),
      login("abe", OTHER), login("BotBuilder", VIA),
      `${at}<Guest> ${login("Abe", OTHER)}`,
      `${at}Abe[${OTHER}] lost connection`]), []);
    assert.deepEqual(await kicked([login("Abe", "/[fd00::5]:1")], "fd00::5"),
      []);
  });

test("an address that cannot be checked stops only the MCP's player",
  async () => {
    const both = (peer) => [login("Abe", peer), login("BotBuilder", peer)];
    for (const [peer, via] of [["IP hidden"], [`x${VIA}`], [`${VIA}x`],
      [VIA, null], ["IP hidden", null]]) {
      const logged = [];
      assert.deepEqual(await kicked(both(peer), via, logged), ["BotBuilder"]);
      assert.match(logged.join(), /^could not check Abe: logged in from/);
    }
  });

test("the MCP's player needs a verified login before each join", async () => {
  const joined = (name) => `${at}${name} joined the game`;
  assert.deepEqual(await kicked([login("BotBuilder", VIA),
    joined("BotBuilder")]), []);
  assert.deepEqual(await kicked([login("BotBuilder", VIA),
    login("Abe", OTHER), joined("BotBuilder")]), ["Abe"]);
  assert.deepEqual(await kicked([joined("BotBuilder"), joined("Abe"),
    `${joined("BotBuilder")} again`]), ["BotBuilder"]);
  assert.deepEqual(await kicked([login("BotBuilder", VIA),
    login("BotBuilder", OTHER), joined("BotBuilder")]),
  ["BotBuilder", "BotBuilder"]);
  assert.deepEqual(await kicked([`${login("BotBuilder", VIA)}\n${login("Abe",
    VIA)}\n${joined("BotBuilder")}\n${joined("BotBuilder")}`]),
  ["BotBuilder"]);
});

test("the guard logs a kick that failed and goes on", async () => {
  const names = [], logged = [];
  const guard = new LoginGuard({ behaviors: {}, viaProxy: async () => null,
    log: (_, line) => logged.push(line),
    kick: async (name) => { names.push(name); throw Error("no rcon"); } });
  const line = login("BotBuilder", OTHER);
  await guard.read(`${line}\n${line}`);
  await guard.read(line);
  assert.deepEqual([names.length, logged.length], [3, 3]);
  assert.match(logged[2], /^failed on ".*BotBuilder.*": no rcon$/);
});
