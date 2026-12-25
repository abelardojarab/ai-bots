// The city's style in the personas and in the design prompt. A stub
// takes lib/core.js's place in the module cache (it needs the live
// secrets); its chatLLM keeps the design prompt and fails the design.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

let prompt = null;
require.cache[require.resolve("../lib/core")] = { exports: {
  log: () => {}, sleep: async () => {}, withTimeout: (promise) => promise,
  rcon: async () => "", readJSON: (_, fallback) => fallback,
  updateJSON: () => {},
  chatLLM: async (_, system) => { prompt = system; return "no plan"; },
} };
const { cityPhrase, designStyle } = require("../lib/citystyle");
const { constructionMethods } = require("../lib/construction");
const { dialogueMethods } = require("../lib/npc/dialogue");
const { TownContext, setGlobalContext } = require("../lib/context");

const style = {
  name: "Rome and Oslo",
  cities: {
    Rome: { look: ["domes", "arches"], blocks: ["quartz_block", "bricks"] },
    Oslo: { look: ["timber"], blocks: ["spruce_planks"] },
  },
  stadium: { look: ["floodlights"], blocks: ["sea_lantern"] },
};

// Returns behaviors with cityStyle set to cityStyle, or without the key
// when cityStyle is undefined, as in a behaviors.json that lacks it.
const behaviorsWith = (cityStyle) =>
  (cityStyle === undefined ? { personaRules: [] }
    : { personaRules: [], cityStyle });

// Runs designBuild for description with behaviorsWith(cityStyle) and
// returns the system prompt it gave the model.
async function designPrompt(description, cityStyle) {
  prompt = null;
  const npc = { ...constructionMethods, name: "N1", cfg: { llm: {} },
    say: async () => {}, ctx: { behaviors: behaviorsWith(cityStyle) } };
  await assert.rejects(npc.designBuild(description, "p1"),
    /design plan failed/);
  return prompt;
}

// Every town service persona() reads answers with this: any property,
// any call, an empty string and an empty list.
const anything = new Proxy(function () {}, {
  get: (_, key) => (key === Symbol.toPrimitive ? () => ""
    : key === Symbol.iterator ? function* () {} : anything),
  apply: () => anything,
});

// Returns the first line of N1's persona with behaviorsWith(cityStyle).
function personaLine(cityStyle) {
  const town = new TownContext({ behaviors: behaviorsWith(cityStyle) });
  setGlobalContext(new Proxy(town,
    { get: (target, key) => (key in target ? target[key] : anything) }));
  const npc = { ...dialogueMethods, name: "N1", queue: [],
    cfg: { personality: "kind" }, mainPlacesText: () => "",
    furnitureText: () => "", wardrobeText: () => "",
    pantryText: () => "" };
  return npc.persona("p1").split("\n")[0];
}

test("the persona names the style, or the medieval city without one",
  () => {
    assert.ok(personaLine(style).includes(" live as players in a walled " +
      "Minecraft city in the style of Rome and Oslo with the human "));
    assert.ok(personaLine(undefined).includes(" live as players in a " +
      "walled medieval Minecraft city with the human "));
    assert.equal(cityPhrase({ cities: style.cities }),
      "a walled medieval Minecraft city");
  });

test("a design gets each city's look and blocks, a stadium's only for one",
  async () => {
    const house = await designPrompt("small house", style);
    assert.match(house, /CITY STYLE: the city mixes Rome and Oslo\./);
    assert.match(house, new RegExp("\nRome: domes, arches; blocks " +
      "minecraft:quartz_block, minecraft:bricks\\."));
    assert.match(house, /\nOslo: timber; blocks minecraft:spruce_planks\./);
    assert.doesNotMatch(house, /floodlights/);
    for (const description of ["soccer field", "Big Stadium",
      "football pitch"]) {
      assert.match(await designPrompt(description, style),
        /\nA stadium: floodlights; blocks minecraft:sea_lantern\.$/);
    }
  });

test("without a stadium entry a stadium design gets only the cities",
  () => {
    const noStadium = { name: style.name, cities: style.cities };
    assert.match(designStyle(noStadium, "stadium"), /spruce_planks\.$/);
  });

test("without a style, a name or cities the design prompt is as it was",
  async () => {
    const plain = await designPrompt("small house", undefined);
    assert.equal(plain, (await designPrompt("small house", style))
      .slice(0, plain.length));
    assert.doesNotMatch(plain, /CITY STYLE/);
    assert.match(plain, /never dirt\.$/);
    assert.equal(designStyle({ cities: style.cities }, "house"), "");
    assert.equal(designStyle({ name: "x", cities: {} }, "house"), "");
    assert.equal(designStyle({ name: "x" }, "house"), "");
  });

// the style the bots run with: every city and the stadium are complete
test("config/behaviors.json's cityStyle names every city and the stadium",
  () => {
    const file = path.join(__dirname, "..", "config", "behaviors.json");
    const live = JSON.parse(fs.readFileSync(file, "utf8")).cityStyle;
    const text = designStyle(live, "stadium");
    for (const name of [...Object.keys(live.cities), "A stadium"]) {
      assert.match(text, new RegExp(`\\n${name}: [^;]+; blocks minecraft:`));
    }
    assert.match(cityPhrase(live), /style of San Francisco, London/);
  });
