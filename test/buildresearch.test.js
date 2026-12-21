// The mayor's build research against a stub web and model: a stub
// takes lib/core.js's place in the module cache (it needs the live
// secrets), and keeps the notes file in memory.
const test = require("node:test");
const assert = require("node:assert/strict");

const files = new Map();
const logged = [];
let calls, answer, results;
require.cache[require.resolve("../lib/core")] = { exports: {
  log: (...parts) => logged.push(parts.join(" ")),
  readJSON: (file, fallback) => structuredClone(files.get(file)) ?? fallback,
  writeJSON: (file, data) => files.set(file, structuredClone(data)),
  webSearch: async (query, limit) => {
    calls.push(["search", query, limit]);
    if (!results) throw new Error("searxng down");
    return { results };
  },
  webFetch: async (url, max) => calls.push(["fetch", url, max]) &&
    `page ${url}`,
  chatLLM: async (llm, system, user) =>
    calls.push(["llm", system, user]) && answer,
} };
const { BuildResearch } = require("../lib/buildresearch");

const style = { name: "Rome and Oslo", cities: {
  Rome: { look: ["domes"], blocks: ["quartz_block"] },
  Oslo: { look: ["timber"], blocks: ["spruce_planks"] } },
  stadium: { look: ["floodlights"], blocks: ["sea_lantern"] } };
const config = { everyHours: 12, targets: [{ place: "gone", kind: "mill" },
  { place: "pitch", kind: "soccer stadium" }, { place: "inn", kind: "inn" }] };
const places = { pitch: { x: 1, z: 2, desc: "a grass pitch" },
  inn: { x: 3, z: 4, desc: "an inn" } };
const ideas = (count) => JSON.stringify({ compare: "ours is flat",
  upgrades: [null, { why: "no task" }, { task: "  " },
    ...Array.from({ length: count },
      (_, i) => ({ task: ` add t${i} `, why: `w${i}` }))] });
const hoursAgo = (hours) => new Date(Date.now() - hours * 3600000)
  .toISOString();

// notes: the notes file's; none: no file yet
function research(notes) {
  calls = []; answer = ideas(3);
  logged.length = 0;
  results = ["a", "b", "c"].map((id) => ({ title: `T${id}`,
    url: `https://${id}.example`, snippet: `S${id}` }));
  if (notes) files.set("f1", { notes });
  else files.delete("f1");
  return new BuildResearch("f1");
}
const turn = (researcher, overrides = {}) => researcher.turn(
  { model: "m1" }, { config, style, places, known: (kind) => `K:${kind}`,
    limit: 2, ...overrides });
const savedNotes = () => files.get("f1").notes;
const queries = () => calls.filter((call) => call[0] === "search")
  .map((call) => call[1]);

// the first known place, the first city; two pages read, two upgrades
test("a look reads two pages and proposes two upgrades at the place",
  async () => {
    const got = await turn(research());
    assert.deepEqual(got, [0, 1].map((i) => ({ task: `add t${i}`,
      why: `compared with builds online: w${i}`, x: 1, z: 2,
      change: true })));
    assert.equal(calls.length, 4);
    assert.deepEqual(calls.slice(0, 3).map((call) => call.slice(1)), [
      ["minecraft Rome style soccer stadium build tutorial", 5],
      ["https://a.example", 2500], ["https://b.example", 2500]]);
    const [, system, user] = calls[3];
    assert.match(system, /mixes Rome and Oslo[^]*A stadium: floodlights/);
    assert.match(user, /^Our soccer stadium, the pitch: a grass pitch\n/);
    assert.match(user, /K:soccer stadium\n[^]*- Tc: Sc\n[^]*page https/);
    const notes = savedNotes();
    assert.equal(notes.length, 1);
    const note = notes[0];
    assert.deepEqual([note.place, note.city, note.compare,
      note.sources.length, note.upgrades.length],
    ["pitch", "Rome", "ours is flat", 2, 2]);
  });

// a look 11 hours ago: none; 13 hours ago: the place not looked at yet,
// in the city after the last look's; then the pitch in the city after
// its own last one
test("the next look waits everyHours, then takes the other place and city",
  async () => {
    const researcher = research([{ place: "pitch", city: "Rome",
      at: hoursAgo(11) }]);
    assert.deepEqual(await turn(researcher), []);
    assert.equal(calls.length, 0);
    researcher.data.notes[0].at = hoursAgo(13);
    const got = await turn(researcher);
    assert.deepEqual(got.map((upgrade) => upgrade.x), [3, 3]);
    researcher.data.notes[1].at = hoursAgo(13);
    await turn(researcher);
    assert.deepEqual(queries(), ["minecraft Oslo style inn build tutorial",
      "minecraft Oslo style soccer stadium build tutorial"]);
  });

// the pitch's latest look (15 h) is newer than the inn's (20 h), though
// its first (30 h) is older
test("the place whose latest look is oldest goes next", async () => {
  const researcher = research([{ place: "pitch", at: hoursAgo(30) },
    { place: "inn", at: hoursAgo(20) }, { place: "pitch", at: hoursAgo(15) }]);
  await turn(researcher);
  const notes = savedNotes();
  assert.equal(notes.length, 4);
  assert.equal(notes[3].place, "inn");
});

// 40 notes, the newest in Oslo: the cities go round from the last one,
// not from the number of notes; a city no longer in the style: Rome
test("the city follows the last look's, past 40 notes and a gone city",
  async () => {
    const old = Array.from({ length: 40 }, (_, i) =>
      ({ place: `p${i}`, city: "Rome", at: hoursAgo(20) }));
    for (const [lastCity, next] of [["Oslo", "Rome"], ["Paris", "Rome"]]) {
      old[39].city = lastCity;
      const researcher = research(old);
      await turn(researcher);
      const first = savedNotes();
      assert.equal(first.length, 40);
      assert.equal(first[39].city, next);
      researcher.data.notes.at(-1).at = hoursAgo(13);
      await turn(researcher);
      const second = savedNotes();
      assert.equal(second.length, 40);
      assert.equal(second[39].city, "Oslo");
    }
  });

// a failed search is noted (the oldest of 40 notes goes) and not retried
test("a failed look is noted and waits everyHours like any other",
  async () => {
    const old = Array.from({ length: 40 }, (_, i) =>
      ({ place: `p${i}`, at: hoursAgo(20) }));
    const researcher = research(old);
    results = null;
    assert.deepEqual(await turn(researcher), []);
    const notes = savedNotes();
    assert.equal(notes.length, 40);
    assert.equal(notes[0].place, "p1");
    assert.equal(notes.at(-1).error, "searxng down");
    results = [];
    assert.deepEqual(await turn(researcher), []);
    assert.equal(calls.length, 1);
  });

// nothing found: the model is not asked to make up other players' builds
test("an empty search, or a reply without upgrades, is a noted failure",
  async () => {
    const empty = research();
    results = [];
    assert.deepEqual(await turn(empty), []);
    assert.deepEqual(calls.map((call) => call[0]), ["search"]);
    const emptyNotes = savedNotes();
    assert.equal(emptyNotes.length, 1);
    assert.equal(emptyNotes[0].error, "the search found nothing");
    const researcher = research();
    answer = '{"compare": "fine"}';
    assert.deepEqual(await turn(researcher), []);
    const failedNotes = savedNotes();
    assert.equal(failedNotes.length, 1);
    assert.match(failedNotes[0].error, /upgrades|filter/);
  });

// a fenced reply with long fields, a missing why, one upgrade wanted and
// nothing known yet
test("a fenced reply is read, cut to size, and limit upgrades kept",
  async () => {
    const researcher = research();
    answer = "Here:\n```json\n" + JSON.stringify({ compare: "c".repeat(400),
      upgrades: [{ task: "t".repeat(200) }, { task: "t2" }] }) + "\n```";
    const got = await turn(researcher, { limit: 1, known: () => "" });
    assert.equal(got.length, 1);
    assert.equal(got[0].task.length, 180);
    assert.equal(got[0].why, "compared with builds online: ");
    const firstNotes = savedNotes();
    assert.equal(firstNotes.length, 1);
    assert.equal(firstNotes[0].compare.length, 300);
    assert.equal(calls.length, 4);
    assert.match(calls[3][1], /at most 1 upgrades\.$/);
    assert.match(calls[3][2], /about such builds: nothing yet\n/);
    answer = JSON.stringify({ upgrades: [{ task: "t",
      why: "w".repeat(200) }] });
    researcher.data.notes[0].at = hoursAgo(13);
    const second = await turn(researcher);
    assert.equal(second.length, 1);
    assert.equal(second[0].why.length, 120);
    const secondNotes = savedNotes();
    assert.equal(secondNotes.length, 2);
    assert.equal(secondNotes[1].compare, "");
  });

test("only the targets with no known place are logged as unknown",
  async () => {
    const lost = () => logged.filter((line) => line.includes("no such"));
    await turn(research());
    assert.deepEqual(lost(), ["research no such place for build "
      + "research: gone"]);
    await turn(research(), { places: { ...places, gone: { x: 0, z: 0 } } });
    assert.deepEqual(lost(), []);
  });

test("no look without a sound config, a positive limit, cities or a known "
  + "place; an unknown place is logged", async () => {
  const researcher = research();
  for (const overrides of [{ config: undefined }, { limit: 0 },
    { style: undefined },
    { config: { ...config, everyHours: 0 } },
    { config: { everyHours: 12 } }, { style: { name: "x" } },
    { style: { ...style, cities: {} } }, { places: { gone: undefined } }]) {
    assert.deepEqual(await turn(researcher, overrides), []);
  }
  assert.equal(calls.length, 0);
  assert.equal(logged.at(-1),
    "research no such place for build research: gone, pitch, inn");
});
