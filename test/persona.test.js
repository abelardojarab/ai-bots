// persona() gives the chat model only the topic blocks the message needs.
const test = require("node:test");
const assert = require("node:assert/strict");
const { dialogueMethods } = require("../lib/npc/dialogue");
const { setGlobalContext } = require("../lib/context");

// Stands for any part of the town that a test does not name: whatever is
// read from it or called on it gives itself again, and "" as text.
const blank = new Proxy(() => blank, { get: (target, key) =>
  key === Symbol.toPrimitive || key === "toString" ? () => "" : blank });
const OTHER = ["animals", "works", "todo", "beds", "reflections", "milestones",
  "stock", "nation", "lessons", "agenda", "areas", "skillsSummary"];
const TOPICS = ["FURNITURE", "WARDROBE", "PANTRY", "WALLS", "CHESTS",
  "ATLAS", "HISTORY"];

// Returns the prompt for message, in a town with something to say on each
// topic. The history has the turns with each player, null before any chat.
function promptFor(message, history = new Map()) {
  const town = { state: { houses: {}, playerHome: {} }, ACTIONS: [],
    behaviors: { personaRules: [], mainPlaces: [] },
    team: { teamSummary: () => "", members: new Map(),
      recentWork: () => "", wallsSummary: () => "<WALLS>" },
    chatlog: { recent: (...limits) => [`<CHAT ${limits}>`] },
    news: { data: { history: [1, 2] }, latest: () => null,
      historyText: (issues) => `<HISTORY><${issues} ISSUES>` },
    chests: { describe: () => "<CHESTS>" },
    structures: { all: () => [1], describe: () => "<ATLAS>" },
    villagers: { list: () => [] }, inventory: { summary: () => "" },
    allPlaces: () => ({}), land: { districts: () => [] } };
  for (const part of OTHER) town[part] = blank;
  setGlobalContext(town);
  const npc = { ...dialogueMethods, name: "Qwen", cfg: {}, queue: [],
    recent: [], furnitureText: () => "<FURNITURE>",
    wardrobeText: () => "<WARDROBE>", pantryText: () => "<PANTRY>",
    mainPlacesText: () => "", history };
  return npc.persona("Abe", { message });
}
// Returns the names of the topic blocks in the prompt for message.
function blocks(message, history) {
  const prompt = promptFor(message, history);
  return TOPICS.filter((topic) => prompt.includes(`<${topic}>`));
}

test("small talk, or no message at all, gets no topic block", () => {
  for (const message of ["hi how are you", "I have to keep going, bye",
    "what a story", undefined]) {
    assert.deepEqual(blocks(message), []);
  }
});

test("a message about a topic gets the blocks of that topic", () => {
  const home = ["FURNITURE", "WARDROBE", "PANTRY"];
  assert.deepEqual(blocks("do you like your bed"), home);
  assert.deepEqual(blocks("are you hungry"), home);
  assert.deepEqual(blocks("do you have a crafting table"), home);
  for (const meal of ["breakfast", "lunch", "dinner"]) {
    assert.deepEqual(blocks(`what's for ${meal}`), home);
  }
  assert.deepEqual(blocks("open the north gate"), ["WALLS"]);
  assert.deepEqual(blocks("what are the city limits"), ["WALLS"]);
  assert.deepEqual(blocks("how many diamonds are there"), ["CHESTS"]);
  assert.deepEqual(blocks("put it in storage"), ["CHESTS"]);
  assert.deepEqual(blocks("let's go on an expedition"), ["ATLAS"]);
  assert.deepEqual(blocks("tell me what happened last week"), ["HISTORY"]);
});

test("a follow-up gets the blocks of the message before it", () => {
  const turn = (role, content) => ({ role, content });
  const asked = [turn("user", "open the north gate"),
    turn("assistant", "done"), turn("user", "how is your pantry"),
    turn("assistant", "low on wheat, says the Gazette")];
  assert.deepEqual(blocks("what else is low", new Map([["Abe", asked]])),
    ["FURNITURE", "WARDROBE", "PANTRY"]);
  assert.deepEqual(blocks("what else is low", null), []);
  assert.deepEqual(blocks("what else is low",
    new Map([["Abe", asked.slice(-1)]])), []);
});

test("15 lines of chat and five issues of the Gazette are enough", () => {
  const prompt = promptFor("what happened last week");
  assert.match(prompt, /<CHAT 15,1400>/);
  assert.match(prompt, /<HISTORY><5 ISSUES>/);
});
