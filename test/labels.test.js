// Sign text rules: plain strings only (no JSON-quoted '"bread"' that shows its quote marks), 15 chars a line, and every
// registered container (chests.js registry + the restaurant's copper/bucket/seed chests and fish barrels) has a chest label.
const fs = require("fs");
const path = require("path");
const { test } = require("node:test");
const assert = require("node:assert");
const { Labels, wrap } = require("../lib/labels");
const { Chests } = require("../lib/chests");
const behaviors = require("../config/behaviors.json");

const labels = new Labels();
// labels.json is the live table (git-ignored): a checkout without it has
// no chest labels to compare, so the live check runs only where it is
const LIVE = fs.existsSync(path.join(__dirname, "..", "labels.json"));

test("sign lines never contain quote marks and fit on a sign", () => {
  for (const l of labels.all()) {
    for (const s of labels.lines(l)) {
      assert.ok(!s.includes('"'), `quote in ${l.place} label at ${l.x} ${l.y} ${l.z}: ${s}`);
      assert.ok(s.length <= 15, `line too long at ${l.x} ${l.y} ${l.z}: ${s}`);
    }
    if (Array.isArray(l.lines)) for (const s of l.lines) assert.ok(String(s).length <= 15 && !String(s).includes('"'), `raw line "${s}" at ${l.x} ${l.y} ${l.z} would be cut or quoted`);
  }
});

test("long subtitles wrap instead of being cut", () => {
  assert.deepStrictEqual(labels.lines({ title: "La Cuisine Française", subtitle: "Restaurant & Bakery" }), ["La Cuisine", "Française", "Restaurant &", "Bakery"]);
  assert.deepStrictEqual(labels.lines({ title: "Cod", subtitle: "" }), ["", "Cod", "", ""]);
  assert.deepStrictEqual(wrap('"bread"'), ["bread"]);
});

test("missingChestLabels - a chest sign beside or above a container "
  + "labels it", () => {
  const table = new Labels();
  table.data = { labels: [
    { group: "chest", x: 0, y: 64, z: 0 },
    { group: "chest", x: 10, y: 65, z: 0 },
    { group: "door", x: 30, y: 64, z: 0 },
    { group: "chest", x: 41, y: 64, z: 1 },
    { group: "chest", x: 50, y: 66, z: 0 },
    { group: "chest", x: 60, y: 63, z: 0 },
  ] };
  const at = (x) => ({ label: `c${x}`, x, y: 64, z: 0 });
  const missing = table.missingChestLabels(
    [0, 1, 10, 30, 40, 50, 60].map(at));
  assert.deepStrictEqual(missing.map((container) => container.label),
    ["c30", "c40", "c50", "c60"]);
});

test("every registered chest outside the storehouse has a chest label",
  { skip: !LIVE && "no labels.json in this checkout" }, () => {
  const r = behaviors.restaurant;
  const containers = new Chests({ behaviors }).all().filter((c) => c.place !== "storehouse");
  for (const [x, y, z] of [r.copperChest, r.milkBar.bucketChest, r.greenhouse.seedChest, ...r.fishing.barrels]) containers.push({ label: "restaurant container", x, y, z });
  const missing = labels.missingChestLabels(containers);
  assert.deepStrictEqual(missing.map((c) => `${c.label} ${c.x} ${c.y} ${c.z}`), []);
});
