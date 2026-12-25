// What the players see in the chat, and what only goes to the routine log.
const test = require("node:test"), assert = require("node:assert/strict");
const commands = [], logged = [];
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: (...line) => logged.push(line.join(" ")), sleep: async () => {},
  rcon: async (command) => commands.push(command) } };
const { setGlobalContext } = require("../lib/context");
const { speechMethods } = require("../lib/npc/speech");

// Lets Mistral, in state, say text; returns the lines of the chat, of the
// routine log and of what the other NPCs know.
async function say(state, text = "Farm care complete.", options = undefined,
  add = null) {
  const chat = [], routine = [], known = [];
  commands.length = logged.length = 0;
  const get = (name) =>
    (["mistral", "gemini"].includes(name?.toLowerCase()) ? {} : null);
  setGlobalContext({ team: { get, isNpc: (name) => !!get(name) },
    chatlog: { add: (_, line) => known.push(line) },
    routineLog: { add: add ?? ((_, line) => routine.push(line)) } });
  await speechMethods.say.call({ ...speechMethods, name: "Mistral",
    cfg: { pitch: 1 }, bot: { entity: { position: { x: 1, y: 2, z: 3 } },
      chat: (line) => chat.push(line) }, ...state }, text, options);
  return { chat, routine, known };
}

test("an NPC's own work goes to the routine log, without a sound",
  async () => {
    for (const state of [{ current: { type: "farm", duty: true } },
      { current: { type: "todocheck", player: "Gemini (boss)" } },
      { current: { type: "farm", player: "Abe" }, speakingTo: "Gemini" }]) {
      const { chat, routine, known } = await say(state);
      assert.deepEqual([chat, routine.length, known], [[], 1, routine]);
      assert.equal(commands.length, 0);
    }
  });

test("what is for the players goes to the chat, with a sound", async () => {
  for (const state of [{}, { current: { type: "farm", player: "Abe" } },
    { current: { type: "farm", duty: true }, speakingTo: "Abe" },
    ...["news", "review", "social"].map((type) =>
      ({ current: { type, duty: true } }))]) {
    const { chat, routine, known } = await say(state);
    assert.deepEqual([chat.length, routine, known], [1, [], chat]);
    assert.match(commands.join(), /^playsound .* 1\.0 2\.0 3\.0 1 1$/);
  }
});

test("say() does what its caller asks rather than guess", async () => {
  const own = { current: { type: "farm", duty: true } };
  const text = "Watch out!";
  assert.deepEqual(await say(own, text, { routine: false }),
    { chat: [text], routine: [], known: [text] });
  assert.deepEqual(await say({}, text, { routine: true }),
    { chat: [], routine: [text], known: [text] });
});

test("say() names the player it answers, once, and splits long lines",
  async () => {
    const chat = async (text) =>
      (await say({ speakingTo: "Abe" }, text)).chat;
    assert.deepEqual(await chat("/ Done\n now "), ["Abe, Done now"]);
    for (const text of ["Sure, Abe!", "Gemini, could you help?",
      "Everyone, come!", "Stock: 5 bread"]) {
      assert.deepEqual(await chat(text), [text]);
    }
    assert.deepEqual((await chat("a".repeat(300))).map((line) => line.length),
      [230, 75]);
  });

test("say() remembers its last 8 lines, and needs no place in the world",
  async () => {
    const chat = [], npc = { ...speechMethods, name: "Mistral",
      bot: { entity: null, chat: (line) => chat.push(line) } };
    commands.length = 0;
    for (let number = 1; number <= 9; number++) await npc.say(`n${number}`);
    assert.deepEqual([chat.length, commands.length], [9, 0]);
    assert.deepEqual(npc.recent.map((line) => line.replace(/^\d\d:\d\d /, "")),
      chat.slice(1));
  });

test("a full disk does not stop the work", async () => {
  await say({ current: { type: "farm" } }, "Done.", undefined,
    () => { throw Error("ENOSPC"); });
  assert.deepEqual(logged, ["Mistral routine log failed: ENOSPC"]);
});
