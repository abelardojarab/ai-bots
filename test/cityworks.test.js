const test = require("node:test");
const assert = require("node:assert/strict");
const { CityWorks, LONDON } = require("../lib/cityworks");
const { TownContext } = require("../lib/context");

test("CityWorks - project lifecycle and query matching", () => {
  const mockCtx = new TownContext({
    team: { addWork: () => {}, work: { entries: [] } },
    behaviors: { signposts: {}, stationNames: {} },
    routes: { setCost: () => {}, saveGrid: () => {} },
    labels: { data: { labels: [] }, save: () => {} },
  });

  const works = new CityWorks(mockCtx, "mock");
  // Reset in-memory test data
  works.data = { nextId: 100, projects: [] };

  const p1 = works.create("Laguna", "path", "path from farm to castle", { street: "Cavendish Square" });
  assert.equal(p1.id, 100);
  assert.equal(p1.kind, "path");
  assert.equal(p1.status, "done");

  const p2 = works.create("Qwen", "building", "cozy library");
  assert.equal(p2.id, 101);

  // Retrieve by ID
  assert.equal(works.get(100).label, "path from farm to castle");
  assert.equal(works.get(101).label, "cozy library");
  assert.equal(works.get(999), null);

  // Query search
  const hit1 = works.find("castle", "Laguna");
  assert.equal(hit1.id, 100);

  const hit2 = works.find("Cavendish Square", "Laguna");
  assert.equal(hit2.id, 100);

  const hitLibrary = works.find("library", "Qwen");
  assert.equal(hitLibrary.id, 101);

  // Fallback to latest by NPC
  const latestLaguna = works.find("", "Laguna");
  assert.equal(latestLaguna.id, 100);

  // a repair round is undone only by name
  const repair = works.recordJob({ name: "Laguna" }, { changes: [[0, 70, 0]],
    label: "floating decorations", upkeep: true });
  assert.equal(works.find("", "Laguna").id, 100);
  assert.equal(works.find("", "Gemini").id, 101);
  assert.equal(works.find("floating decorations", "Laguna"), repair);
});

test("a build stopped halfway is marked, and can still be undone", () => {
  const works = new CityWorks({}, "mock");
  works.data = { nextId: 1, projects: [] };
  const record = (stopped) => works.recordJob({ name: "Qwen" },
    { changes: [[0, 70, 0]], label: "golem farm", stopped });
  assert.equal(record(false).stopped, false);
  const half = record(true);
  assert.equal(half.stopped, true);
  assert.equal(works.find("golem farm", "Qwen"), half);
});

test("LONDON street pool - contains expected Sherlock Holmes / historic London streets", () => {
  assert.ok(LONDON.includes("Pall Mall"));
  assert.ok(LONDON.includes("Savile Row"));
  assert.ok(LONDON.includes("Baker Street") === false, "Baker Street is reserved for the north station");
  assert.ok(LONDON.includes("Montague Street"));
  assert.ok(LONDON.length >= 40);
});

test("signpost names fit on a sign line next to the arrow", () => {
  const { fitName } = require("../lib/cityworks");
  assert.equal(fitName("Titanic"), "Titanic");
  assert.equal(fitName("French Greenhouse"), "F. Greenhouse");
  assert.equal(fitName("The Hall of Records"), "Hall Records");
  for (const n of ["Stadium Village Lightning Tower", "Supercalifragilistic"]) assert.ok(fitName(n).length <= 13);
});
