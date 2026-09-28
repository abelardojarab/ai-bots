// Sign text rules: plain strings only (no JSON-quoted '"bread"' that shows its quote marks), 15 chars a line, and every
// registered container (chests.js registry + the restaurant's copper/bucket/seed chests and fish barrels) has a chest label.
const { test } = require("node:test");
const assert = require("node:assert");
const { Labels, wrap } = require("../lib/labels");
const { Chests } = require("../lib/chests");
const behaviors = require("../config/behaviors.json");

const labels = new Labels();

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

test("every registered chest outside the storehouse has a chest label", () => {
  const r = behaviors.restaurant;
  const containers = new Chests({ behaviors }).all().filter((c) => c.place !== "storehouse");
  for (const [x, y, z] of [r.copperChest, r.milkBar.bucketChest, r.greenhouse.seedChest, ...r.fishing.barrels]) containers.push({ label: "restaurant container", x, y, z });
  const missing = labels.missingChestLabels(containers);
  assert.deepStrictEqual(missing.map((c) => `${c.label} ${c.x} ${c.y} ${c.z}`), []);
});
