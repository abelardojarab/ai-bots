// Who is welcomed when, by whom and how.
const test = require("node:test"), assert = require("node:assert/strict");
const { Welcome, host, greeting } = require("../lib/welcome");
const { setGlobalContext } = require("../lib/context");
const { dialogueMethods } = require("../lib/npc/dialogue");
const MINUTE = 60000, START = 1e12;

function town(state = {}) {
  const counted = { saves: 0 };
  const welcome = new Welcome({ state, saveState: () => { counted.saves++; },
    behaviors: { humans: { operators: ["Abe"] } } });
  return { welcome, state, counted };
}

test("a new player is welcomed once, as a newcomer", () => {
  const { welcome } = town();
  welcome.note(["Steve"], START);
  assert.deepEqual(welcome.next(), { player: "Steve", first: true });
  welcome.note(["Steve"], START + MINUTE);
  assert.equal(welcome.next(), null);
});

test("an operator is no newcomer", () => {
  const { welcome } = town();
  welcome.note(["Abe"], START);
  assert.deepEqual(welcome.next(), { player: "Abe", first: false });
});

test("who comes back within half an hour is not welcomed again", () => {
  // the bots restarted: only the state is left
  const { welcome } = town({ visitors: { Steve: START } });
  welcome.note(["Steve"], START + 29 * MINUTE);
  assert.equal(welcome.next(), null);
  welcome.note(["Steve"], START + 59 * MINUTE);
  assert.deepEqual(welcome.next(), { player: "Steve", first: false });
});

test("a welcome waits ten minutes, and not for one who left", () => {
  const { welcome } = town();
  for (let minute = 0; minute <= 10; minute++) {
    welcome.note(["Steve"], START + minute * MINUTE);
  }
  assert.equal(welcome.waiting.size, 1);
  welcome.note(["Steve"], START + 10 * MINUTE + 1);
  assert.equal(welcome.next(), null);
  welcome.note(["Kim"], START);
  welcome.note([], START + 1);
  assert.equal(welcome.next(), null);
});

test("the state is saved on arrival and every five minutes after", () => {
  const { welcome, counted } = town();
  welcome.note([], START);
  assert.equal(counted.saves, 0);
  for (const minute of [0, 4, 6]) {
    welcome.note(["Steve"], START + minute * MINUTE);
  }
  assert.equal(counted.saves, 2);
  welcome.note(["Steve", "Kim"], START + 7 * MINUTE);
  assert.equal(counted.saves, 3, "one who comes is saved at once");
});

test("a free NPC goes, else one on its agenda, never the paid one", () => {
  const npc = (name, more) => ({ name, cfg: {}, bot: { entity: {} },
    running: true, current: {}, ...more });
  const mayor = npc("Gemini", { cfg: { paid: true }, running: false });
  const asleep = npc("Qwen", { running: false, sleepingNow: true });
  const playing = npc("Kit", { running: false, playing: true });
  const gone = npc("Bo", { running: false, bot: {} });
  const onAgenda = npc("Mistral", { current: { agenda: true } });
  const free = npc("Glimmer", { running: false });
  const none = [mayor, asleep, playing, gone, npc("Mo")];
  assert.equal(host(none), undefined);
  assert.equal(host([...none, onAgenda]), onAgenda);
  assert.equal(host([...none, onAgenda, free]), free);
});

test("a newcomer hears who the NPC is, others are welcomed back", () => {
  assert.match(greeting("Qwen", { player: "Steve", first: true }),
    /^Welcome to Wolf Ridge, Steve! I'm Qwen, /);
  assert.match(greeting("Qwen", { player: "Abe", first: false }),
    /^Welcome back, Abe!/);
});

test("the NPC goes to the player before it speaks, unless they left or it is "
  + "told to stop",
  async () => {
    // after: who is there when the NPC arrives
    const run = async (humans, cancel, after = humans) => {
      const did = [];
      setGlobalContext({ team: { humans: () =>
        (did.length ? after : humans) } });
      await dialogueMethods.welcome.call({ name: "Qwen", cancel,
        comeToPlayer: async (player) => did.push(`to ${player}`),
        say: async (text) => did.push(text),
        emote: async (kind, player) => did.push(`${kind} ${player}`) },
      { player: "Steve", first: true });
      return did;
    };
    assert.deepEqual(await run(["Steve"]), ["to Steve",
      greeting("Qwen", { player: "Steve", first: true }), "wave Steve"]);
    assert.deepEqual(await run([]), []);
    assert.deepEqual(await run(["Steve"], true), ["to Steve"]);
    assert.deepEqual(await run(["Steve"], false, []), ["to Steve"]);
  });
