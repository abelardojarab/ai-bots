// Floating-structure check and the structure atlas (lib/structures.js) with a fake world.
const { test } = require("node:test");
const assert = require("node:assert");
const S = require("../lib/structures");

// world: grass ground at y=64 everywhere; `blocks` overrides
const world = (blocks) => ({ blockAt: (p) => ({ name: blocks[`${p.x},${p.y},${p.z}`] ?? (p.y <= 64 ? "grass_block" : "air") }) });
const box = { x1: 0, x2: 6, z1: 0, z2: 6, y1: 60, y2: 80 };

test("a floor hanging over the ground is floating", () => {
  const b = {};
  for (let x = 1; x <= 4; x++) for (let z = 1; z <= 4; z++) b[`${x},70,${z}`] = "oak_planks";
  const f = S.analyzeFloating(world(b), box);
  assert.strictEqual(f.length, 16);
  assert.ok(f.every((c) => c.gap === 5 && c.ground === 64));
});

test("a house on the ground with roof eaves is not floating", () => {
  const b = {};
  for (let x = 1; x <= 5; x++) for (let z = 1; z <= 5; z++) b[`${x},65,${z}`] = "cobblestone";            // floor on the ground
  for (let y = 66; y <= 68; y++) for (const [x, z] of [[1, 1], [5, 1], [1, 5], [5, 5]]) b[`${x},${y},${z}`] = "oak_log"; // posts
  for (let x = 0; x <= 6; x++) for (let z = 0; z <= 6; z++) if (x === 0 || z === 0 || x === 6 || z === 6) b[`${x},69,${z}`] = "oak_planks"; // eave ring
  assert.deepStrictEqual(S.analyzeFloating(world(b), box), []);
});

test("with a snapshot only the new blocks count, and natural overhangs are ignored", () => {
  const before = S.snapshot(world({ "2,70,2": "stone" }), box);        // a natural stone overhang already there
  const b = { "2,70,2": "stone", "3,70,3": "stone_bricks" };
  const f = S.analyzeFloating(world(b), box, before);
  assert.deepStrictEqual(f.map((c) => `${c.x},${c.z}`), ["3,3"]);
});

test("atlas knows what a trip is worth and finds places by name", () => {
  const A = new S.Structures(() => ({ "north station": { x: 0, y: 70, z: -100 } }));
  A.data = { structures: [] }; A.save = () => {}; A.all = () => A.data.structures;
  const s = A.add({ id: "minecraft:trial_chambers", x: -200, z: -300, name: "The Trial Vaults" });
  assert.strictEqual(A.add({ id: "minecraft:trial_chambers", x: -210, z: -290 }), s, "same structure is not added twice");
  assert.match(A.line(s), /trial keys/);
  assert.match(A.line(s), /north station/);
  assert.strictEqual(A.find("trial vaults"), s);
  assert.strictEqual(S.infoFor("minecraft:mansion").kind, "woodland mansion");
  assert.match(A.compassItem(s), /custom_name":\{text:"Compass: The Trial Vaults"/);
});
