const test = require("node:test");
const assert = require("node:assert/strict");

// lib/core.js needs the live secrets: a stub server and model take its
// place in the module cache
const sent = [];
let nearby = [];   // the villager names the stub finds near a player
const asked = [];
const ANSWER = "Oceans are deep. Whales sing. Fish swim.";
let reply = ANSWER;   // the model's reply: text, an Error or a promise
const fakeCore = {
  log: () => {},
  rcon: async (command) => {
    sent.push(command);
    if (/^execute at /.test(command)) {
      return nearby.map((name) => `entity data: "${name}"`).join("\n");
    }
    return "";
  },
  chatLLM: async (llm, system, user) => {
    asked.push({ llm, system, user });
    if (reply instanceof Error) throw reply;
    return reply;
  },
};
require.cache[require.resolve("../lib/core")] = { exports: fakeCore };
const librarians = require("../lib/librarians");

const libraryFloors = { area: "t", box: { x1: 0, x2: 9, z1: 0, z2: 9 },
  floors: { "floor 4": { name: "Oceans", topic: "sea life",
    city: "the aquarium" }, "floor 5": { name: "Egypt", topic: "pyramids" } } };
const villagers = [{ name: "Ida", floor: "floor 4" }, { name: "Bob" },
  { name: "Uli", floor: "floor 4" }];
let registry = villagers;
let online = [];
let seen = {};   // where the online NPCs' bots see each player
let areas = {};
let latest = null;
let work = "";
const context = {
  behaviors: { libraryFloors, mainPlaces: ["plaza", "aquarium"],
    signposts: {} },
  areas: () => areas,
  villagers: { list: () => registry },
  news: { latest: () => latest },
  team: { humans: () => ["Abe", "Cy"], recentWork: () => work,
    online: () => online },
  chatlog: { add: (who, text, kind) =>
    sent.push(`chatlog ${who} (${kind}): ${text}`) },
};
// new librarians, and the stubs back to a tower with Ida near the
// players and an unpaid NPC with a model online
function fresh() {
  sent.length = 0;
  asked.length = 0;
  nearby = ["Ida"];
  registry = villagers;
  reply = ANSWER;
  seen = { Abe: { entity: { position: { x: 5, y: 80, z: 5 } } },
    Cy: { entity: { position: { x: 6, y: 81, z: 5 } } } };
  online = [{ cfg: { paid: true, llm: "paid" } },
    { cfg: { llm: "free" }, bot: { players: seen } }];
  areas = { t: { areas: { "floor 4": { x: 5, y: 80, z: 5 },
    "floor 5": { x: 5, y: 84, z: 5 } } } };
  latest = { headline: "NEW TOWER OPENS" };
  context.behaviors.signposts = { names: { t: "Star Tower" } };
  work = "Qwen built a road";
  return new librarians.Librarians(context);
}
const matching = (pattern) => sent.filter((each) => pattern.test(each));
const tellraws = () => matching(/^tellraw /);
const said = (command) => JSON.parse(command.replace(/^tellraw \S+ /, ""));

test("due marks a key and waits ms before it is due again", () => {
  const marks = new Map();
  assert.equal(librarians.due(marks, "a", 1000, 50), true);
  assert.equal(librarians.due(marks, "a", 1049, 50), false);
  assert.equal(librarians.due(marks, "b", 1049, 50), true);
  assert.equal(librarians.due(marks, "a", 1050, 50), true);
});

test("due forgets the marks older than ms", () => {
  const marks = new Map();
  librarians.due(marks, "a", 0, 50);
  librarians.due(marks, "b", 40, 50);
  librarians.due(marks, "c", 60, 50);
  assert.deepEqual([...marks.keys()], ["b", "c"]);
});

test("the nearest name among the keepers is the librarian", () => {
  const keepers = villagers.filter((each) => each.floor);
  assert.equal(librarians.keeperAmong(["Bob", "Uli", "Ida"], keepers).name,
    "Uli");
  assert.equal(librarians.keeperAmong(["Bob", "Zed"], keepers), null);
});

test("the gate holds one call per librarian and a cap per minute", () => {
  const gate = new librarians.Gate(2);
  assert.equal(gate.start("Ida", 0), true);
  assert.equal(gate.start("Ida", 1), false);
  assert.equal(gate.start("Uli", 2), true);
  gate.done("Ida");
  assert.equal(gate.start("Ida", 3), false, "two calls this minute");
  assert.equal(gate.start("Ida", 60000), true);
});

test("the prompt names the librarian, its floor, tower, topic and facts",
  () => {
    const system = librarians.prompt({ name: "Ida" },
      { name: "Oceans", topic: "sea life", city: "the aquarium" },
      "Star Tower", "FACTS");
    for (const part of ["Ida", "Oceans floor", "the Star Tower",
      "sea life", "the aquarium", "at most 2 short sentences", "FACTS"]) {
      assert.ok(system.includes(part), part);
    }
    const noCity = librarians.prompt({ name: "Ida" },
      { name: "O", topic: "t" }, "T", "");
    assert.ok(!noCity.includes("relates to"));
  });

test("a top floor named like its tower is named once", () => {
  const system = librarians.prompt({ name: "Ida" },
    { name: "Planetarium", topic: "stars" }, "Planetarium", "");
  assert.ok(system.startsWith("You are Ida, the librarian of the "
    + "Planetarium of Wolf Ridge, a Minecraft city."), system);
});

test("an answer is cut to two sentences, without quotes", () => {
  assert.equal(librarians.shortAnswer("One. Two! Three?"), "One. Two!");
  assert.equal(librarians.shortAnswer("It is 3.5 blocks. Yes."),
    "It is 3.5 blocks. Yes.");
  assert.equal(librarians.shortAnswer('Say "hi"\nnow'), "Say hi now");
  assert.equal(librarians.shortAnswer("x".repeat(300)).length, 240);
});

test("each player near a librarian is greeted with its floor and topic, "
  + "once per cooldown per player and librarian", async () => {
  const keepers = fresh();
  await keepers.greetTick(0);
  await keepers.greetTick(60000);
  const greetings = tellraws();
  assert.equal(greetings.length, 2);
  assert.match(greetings[0], /^tellraw Abe /);
  assert.match(greetings[1], /^tellraw Cy /);
  const [, name, line] = said(greetings[0]);
  assert.equal(name.text, "<Ida the librarian> ");
  assert.match(line.text, /Welcome to the Oceans floor\. .*sea life!$/);
  const lookups = matching(/^execute at /);
  assert.equal(lookups.length, 4);
  assert.match(lookups[0],
    /distance=\.\.4,sort=nearest\] run data get entity @s CustomName$/);
  await keepers.greetTick(3 * 60000);
  assert.equal(tellraws().length, 4);
  nearby = ["Uli"];
  await keepers.greetTick(3 * 60000 + 1);
  assert.equal(tellraws().length, 6, "each librarian has its own cooldown");
});

test("a player greeted by the floor's only librarian is not looked up "
  + "again until its cooldown ends", async () => {
  const keepers = fresh();
  registry = [{ name: "Ida", floor: "floor 4" }];
  await keepers.greetTick(0);
  await keepers.greetTick(3 * 60000 - 1);
  assert.equal(matching(/^execute at /).length, 2);
  await keepers.greetTick(3 * 60000);
  assert.equal(matching(/^execute at /).length, 4);
  assert.equal(tellraws().length, 4);
});

test("no librarian near, or no library, means no greeting", async () => {
  const keepers = fresh();
  nearby = ["Bob"];
  await keepers.greetTick(0);
  areas = {};
  nearby = ["Ida"];
  await keepers.greetTick(1);
  assert.deepEqual(tellraws(), []);
  assert.equal(matching(/^execute at /).length, 2, "no lookup without one");
});

test("no villager keeping a floor means no lookup", async () => {
  const keepers = fresh();
  registry = [{ name: "Ida" }];
  await keepers.greetTick(0);
  assert.deepEqual(sent, []);
});

test("a librarian answers a line once with a free NPC's model",
  async () => {
    const keepers = fresh();
    await keepers.heard("Abe", "what lives in the sea?", false, 0);
    await keepers.heard("Abe", "what lives in the sea?", false, 10);
    assert.equal(asked.length, 1);
    const [{ llm, system, user }] = asked;
    assert.equal(llm, "free");
    assert.equal(user, "Abe: what lives in the sea?");
    for (const part of ["the Star Tower", "Main places: plaza, aquarium.",
      "NEW TOWER OPENS", "Qwen built a road"]) {
      assert.ok(system.includes(part), part);
    }
    const lookups = matching(/^execute at /);
    assert.equal(lookups.length, 1);
    assert.match(lookups[0], /^execute at Abe .*distance=\.\.5,/);
    const answers = tellraws();
    assert.equal(answers.length, 1);
    assert.match(answers[0], /^tellraw Abe /);
    assert.equal(said(answers[0])[2].text, "Oceans are deep. Whales sing.");
    assert.ok(sent.includes(
      "chatlog Ida (npc): Oceans are deep. Whales sing."));
  });

test("a tower with no signpost name goes by its area key", async () => {
  const keepers = fresh();
  context.behaviors.signposts = { names: {} };
  await keepers.heard("Abe", "hi", false, 0);
  assert.equal(asked.length, 1);
  assert.ok(asked[0].system.includes("the t of Wolf Ridge"));
});

test("the same line from another player is answered too", async () => {
  const keepers = fresh();
  await keepers.heard("Abe", "hi", false, 0);
  await keepers.heard("Cy", "hi", false, 1);
  assert.equal(asked.length, 2);
});

test("facts say when there is no Gazette or work, and stay short",
  async () => {
    const keepers = fresh();
    latest = null;
    work = "";
    const facts = keepers.facts();
    assert.ok(!facts.includes("Gazette"));
    assert.ok(facts.includes("Recent work: none."));
    work = "w".repeat(2000);
    assert.equal(keepers.facts().length, 1200);
  });

test("a line for the NPCs, with no librarian near, or with no free "
  + "model online is not answered", async () => {
  const keepers = fresh();
  await keepers.heard("Abe", "Qwen, build a house", true, 0);
  nearby = ["Bob"];
  await keepers.heard("Abe", "hello", false, 0);
  nearby = ["Ida"];
  online = [{ cfg: { paid: true, llm: "paid" } }, { cfg: {} }];
  await keepers.heard("Abe", "anyone?", false, 0);
  assert.equal(asked.length, 0);
  assert.equal(matching(/^execute at /).length, 1, "only for hello");
});

test("a librarian answers one line at a time", async () => {
  const keepers = fresh();
  let answer;
  reply = new Promise((resolve) => { answer = resolve; });
  const first = keepers.heard("Abe", "one", false, 0);
  await new Promise((resolve) => setImmediate(resolve));
  await keepers.heard("Abe", "two", false, 1);
  answer("Fine.");
  await first;
  assert.equal(asked.length, 1);
  assert.equal(tellraws().length, 1);
});

test("the librarians start at most six answers a minute", async () => {
  const keepers = fresh();
  for (let index = 0; index < 8; index++) {
    await keepers.heard("Abe", `line ${index}`, false, index);
  }
  assert.equal(asked.length, 6);
});

test("a failed or empty answer says nothing and frees the librarian",
  async () => {
    const keepers = fresh();
    reply = "";
    await keepers.heard("Abe", "one", false, 0);
    reply = new Error("down");
    await keepers.heard("Abe", "two", false, 1);
    assert.equal(asked.length, 2);
    assert.deepEqual(tellraws(), []);
    assert.equal(keepers.gate.start("Ida", 2), true);
  });

test("a player outside the tower, unseen, or on a floor nobody keeps is "
  + "not asked about, so no keeper elsewhere answers", async () => {
  const where = [{ x: 30, y: 80, z: 5 }, undefined, { x: 5, y: 85, z: 5 }];
  for (const position of where) {
    const library = fresh();
    seen.Abe = position ? { entity: { position } } : {};
    assert.equal(await library.near("Abe", 5), null, String(position?.y));
    await library.heard("Abe", "hello there", false);
    assert.deepEqual([sent.length, asked.length], [0, 0]);
  }
});

test("the keeper of the player's floor answers; one of another floor "
  + "near the player does not", async () => {
  const library = fresh();
  registry = [{ name: "Ida", floor: "floor 5" }, { name: "Uli",
    floor: "floor 4" }];
  nearby = ["Ida", "Uli"];
  const near = await library.near("Abe", 5);
  assert.equal(near.keeper.name, "Uli");
  assert.equal(near.floor.key, "floor 4");
});

test("no reply gives no answer; facts without main places name none",
  () => {
    assert.equal(librarians.shortAnswer(undefined), "");
    assert.equal(librarians.shortAnswer(null), "");
    const library = fresh();
    const places = context.behaviors.mainPlaces;
    delete context.behaviors.mainPlaces;
    try {
      assert.match(library.facts(), /^Main places: \./);
    } finally {
      context.behaviors.mainPlaces = places;
    }
  });
