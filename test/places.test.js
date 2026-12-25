const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const fs = require("fs");
const { PlacesManager } = require("../lib/places");

test("PlacesManager - loads and looks up exact place keys", () => {
  const mockState = {
    houses: {
      Qwen: { x: -34, y: 70, z: 46, style: "medieval_house" },
      Mistral: { door: { x: 30, y: 70, z: 52 } },
    },
    playerHome: { x: -33, y: 69, z: 33, approach: { x: -32, y: 69, z: 33 } },
  };

  const mgr = new PlacesManager({
    state: mockState,
    houseEntrance: (h) => (h.style === "medieval_house" ? { x: h.x + 6, y: h.y, z: h.z - 1 } : h.door),
  });

  // Inject sample places directly
  mgr.places = {
    plaza: { x: 0, y: 69, z: 0, desc: "central town plaza", aliases: ["town center", "square"] },
    stadium: { x: 0, y: 69, z: 160, desc: "city soccer and track stadium", aliases: ["soccer field", "pitch"] },
    storehouse: { x: -54, y: 69, z: 122, desc: "main town storage" },
  };

  // 1. Exact match
  const plazaHit = mgr.find("plaza");
  assert.ok(plazaHit, "should find plaza");
  assert.equal(plazaHit[0], "plaza");
  assert.equal(plazaHit[1].x, 0);

  // 2. Alias match
  const soccerHit = mgr.find("soccer field");
  assert.ok(soccerHit, "should find stadium by alias 'soccer field'");
  assert.equal(soccerHit[0], "stadium");
  assert.equal(soccerHit[1].z, 160);

  // 3. Dynamic house resolution from state
  const qwenHouse = mgr.find("qwen house");
  assert.ok(qwenHouse, "should dynamically resolve qwen house");
  assert.equal(qwenHouse[1].x, -34 + 6);

  const playerHouse = mgr.find("player house");
  assert.ok(playerHouse, "should dynamically resolve player house");
  assert.equal(playerHouse[1].x, -32);
});

test("PlacesManager - a place's alias beats a sign of that name; any other "
  + "exact name is itself", () => {
  const mgr = new PlacesManager({});
  mgr.places = { dome: { source: "sign" }, farm: { source: "sign" },
    tower: { aliases: ["dome", "port"] }, port: {} };
  assert.deepEqual(["dome", "farm", "port"].map((name) => mgr.find(name)[0]),
    ["tower", "farm", "port"]);
});

test("PlacesManager - handles fuzzy queries with stop-words", () => {
  const mgr = new PlacesManager({});
  mgr.places = {
    "science tower": { x: 37, y: 70, z: 27, desc: "18-floor science observation tower", aliases: ["tower", "observatory"] },
    "animal pens": { x: -57, y: 69, z: 2, desc: "pens with sheep, cows, pigs, chickens" },
  };

  // Queries with stop words: "take me to the science tower please"
  const hit = mgr.find("take me to the science tower please");
  assert.ok(hit, "should find science tower through stop words");
  assert.equal(hit[0], "science tower");

  const pensHit = mgr.find("the animal pens");
  assert.ok(pensHit, "should find animal pens");
  assert.equal(pensHit[0], "animal pens");

  // Empty or stop-word only queries return null
  assert.equal(mgr.find(""), null);
  assert.equal(mgr.find("the at of"), null);
});

test("PlacesManager - summary lists entries", () => {
  const mgr = new PlacesManager({});
  mgr.places = {
    port: { x: 47, y: 70, z: 23, desc: "city port" },
    titanic: { x: 86, y: 68, z: 32, desc: "RMS Titanic model" },
  };

  const summary = mgr.summary(10);
  assert.ok(summary.includes("port (47 70 23)"));
  assert.ok(summary.includes("titanic (86 68 32)"));
});
