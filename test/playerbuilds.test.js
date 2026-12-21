// Watching what the players build, against fake bots: a stub takes
// lib/core.js's place in the module cache (it needs the live secrets),
// and keeps the notes file in memory.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");

const files = new Map();
const logged = [];
let design = null;   // the design prompt's user part
require.cache[require.resolve("../lib/core")] = { exports: {
  log: (...parts) => logged.push(parts.join(" ")),
  readJSON: (file, fallback) => structuredClone(files.get(file)) ?? fallback,
  writeJSON: (file, data) => files.set(file, structuredClone(data)),
  sleep: async () => {}, withTimeout: (promise) => promise,
  rcon: async () => "", updateJSON: () => {},
  chatLLM: async (_, system, user) => { design = user; return "no plan"; },
} };
const { PlayerBuilds, placer, addPlacement, summarize, describe } =
  require("../lib/playerbuilds");
const { constructionMethods } = require("../lib/construction");

const MINUTE = 60000;
const eye = (x, y, z) => ({ x, y, z });
const at = (player, x, y, z, block, minute) =>
  ({ player, x, y, z, block, at: minute * MINUTE });

// the nearest holder within 6 of the block's centre; a wall torch is a
// torch; holding something else or standing too far does not count
test("a block is placed by the nearest player holding it in reach", () => {
  const p1 = { name: "p1", held: "stone", eye: eye(4.5, 0.5, 0.5) };
  const p2 = { name: "p2", held: "stone", eye: eye(0.5, 0.5, 6.5) };
  const p3 = { name: "p3", held: "dirt", eye: eye(1.5, 0.5, 0.5) };
  assert.equal(placer({ x: 0, y: 0, z: 0 }, "stone", [p1, p2, p3]), "p1");
  assert.equal(placer({ x: 0, y: 0, z: 0 }, "stone", [p2]), "p2");
  assert.equal(placer({ x: 0, y: 0, z: -1 }, "stone", [p2]), null);
  assert.equal(placer({ x: 0, y: 0, z: 0 }, "dirt", [p1, p2]), null);
  const torch = { name: "p4", held: "torch", eye: eye(0.5, 1.5, 0.5) };
  assert.equal(placer({ x: 0, y: 0, z: 0 }, "wall_torch", [torch]), "p4");
});

// a session takes its player's placements within 20 of its box and
// less than 3 minutes after its last one
test("placements group by player, distance and pause", () => {
  const sessions = [];
  addPlacement(sessions, at("p1", 5, 66, -1, "stone", 1));
  addPlacement(sessions, at("p1", 0, 64, 0, "stone", 2));
  addPlacement(sessions, at("p1", 25, 70, -3, "dirt", 4));
  addPlacement(sessions, at("p1", 46, 64, 0, "dirt", 4));
  addPlacement(sessions, at("p2", 1, 64, 0, "dirt", 4));
  addPlacement(sessions, at("p1", 0, 64, 0, "stone", 7));
  addPlacement(sessions, at("p1", 0, 85, 0, "stone", 7));
  addPlacement(sessions, at("p1", 0, 84, 0, "stone", 7));
  assert.equal(sessions.length, 5);
  assert.deepEqual(sessions[0], { player: "p1", first: MINUTE, count: 3,
    last: 4 * MINUTE, blocks: { stone: 2, dirt: 1 },
    box: { x1: 0, x2: 25, y1: 64, y2: 70, z1: -3, z2: 0 } });
  assert.deepEqual(sessions.map((open) => [open.player, open.count]),
    [["p1", 3], ["p1", 1], ["p2", 1], ["p1", 2], ["p1", 1]]);
});

test("a placement over 20 from the box on any side is another session",
  () => {
    for (const axis of ["x", "y", "z"]) {
      for (const [away, count] of [[20, 1], [21, 2], [-20, 1], [-21, 2]]) {
        const sessions = [];
        const placed = at("p1", 0, 0, 0, "stone", 0);
        addPlacement(sessions, placed);
        addPlacement(sessions, { ...placed, [axis]: away });
        assert.equal(sessions.length, count, `${axis} ${away}`);
      }
    }
  });

// Returns a session of blocks ({ name: count }) in a box of w x d x h.
const session = (w, d, h, blocks) => ({ player: "p1", first: 2 * MINUTE,
  last: 6 * MINUTE, count: 9, blocks,
  box: { x1: 10, x2: 9 + w, y1: 64, y2: 63 + h, z1: -5, z2: -6 + d } });

test("a session's note has its kind, size, palette and features", () => {
  const many = Object.fromEntries(Array.from({ length: 14 },
    (_, i) => [`b${i}`, i + 1]));
  const note = summarize(session(5, 4, 4, { ...many, oak_stairs: 3,
    stone_slab: 2, glass_pane: 30, oak_fence: 1, stone_wall: 1,
    lantern: 1 }));
  assert.equal(note.kind, "building");
  assert.deepEqual(note.palette.slice(0, 3),
    [["glass_pane", 30], ["b13", 14], ["b12", 13]]);
  assert.equal(note.palette.length, 12);
  assert.deepEqual(note.features,
    { stairs: 3, slabs: 2, fences: 1, walls: 1, lanterns: 1, panes: 30 });
  assert.deepEqual(summarize(session(5, 4, 4, { oak_door: 1 })).features,
    { doors: 1 });
  assert.deepEqual({ ...note, palette: null, features: null }, {
    player: "p1", at: new Date(2 * MINUTE).toISOString(), minutes: 4, x: 12,
    z: -3, kind: "building", count: 9, size: { w: 5, d: 4, h: 4 },
    palette: null, features: null });
  assert.equal(summarize(session(18, 6, 2, {})).kind, "path");
  assert.equal(summarize(session(2, 6, 2, {})).kind, "path");
  assert.equal(summarize(session(17, 6, 2, {})).kind, "decoration");
  assert.equal(summarize(session(5, 1, 2, {})).kind, "decoration");
  assert.equal(summarize(session(6, 2, 3, {})).kind, "decoration");
  assert.equal(summarize(session(4, 3, 4, {})).kind, "decoration");
  assert.equal(summarize(session(5, 4, 3, {})).kind, "decoration");
  assert.equal(describe({ ...note, place: "inn",
    palette: [["glass_pane", 30], ["b1", 2]], features: { doors: 1 } }),
  "p1 built a building 5x4x4 near inn: glass_pane 30, b1 2; 1 doors");
  assert.match(describe({ ...note, place: "inn", features: {} }),
    /b3 4$/);
});

// Returns a fake bot that sees players ({ name: [held, x, y, z, mode] }).
const bot = (players) => ({ players: Object.fromEntries(Object.entries(
  players).map(([name, [held, x, y, z, gamemode = 1]]) => [name,
  { username: name, gamemode, entity: name === "away" ? undefined
    : { heldItem: held && { name: held }, position: new Vec3(x, y, z) } }])) });
const block = (name, x = 0) => ({ name, position: new Vec3(x, 64, 0) });
const AIR = block("air");

function watcher(notes = []) {
  files.set("f1", { notes });
  return new PlayerBuilds({ file: "f1", exclude: new Set(["helper"]),
    team: { isNpc: (name) => name === "Npc1" },
    placeOf: ({ x, z }) => `place ${x} ${z}` });
}

test("only a player's air-to-block change is added, once", () => {
  const builds = watcher();
  const near = (held) => [held, 2, 63, 0];
  builds.blockUpdate(bot({ Npc1: near("stone"), Helper: near("stone"),
    spec: [...near("stone"), 3], away: near("stone"),
    empty: near(null) }), AIR, block("stone"));
  builds.blockUpdate(bot({ p1: near("stone") }), block("dirt"),
    block("stone"));
  builds.blockUpdate(bot({ p1: near("stone") }), null, block("stone"));
  // a change to no block, or to air, looks at nobody
  const unseen = { get players() { return assert.fail("looked"); } };
  builds.blockUpdate(unseen, AIR, null);
  builds.blockUpdate(unseen, AIR, block("cave_air"));
  assert.equal(builds.open.length, 0);
  const stone = (now) => {
    builds.blockUpdate(bot({ p1: near("stone") }), AIR, block("stone"), now);
    return builds.open[0].blocks.stone;
  };
  assert.equal(stone(0), 1);
  builds.blockUpdate(unseen, AIR, block("stone"), 1);
  // eyes 1.62 above the feet: 4.9 from the block, the feet 6.5
  builds.blockUpdate(bot({ p1: ["dirt", 2, 58, 0] }), block("cave_air"),
    block("dirt", 1), 10);
  assert.equal(builds.open.length, 1);
  assert.deepEqual(builds.open[0].blocks, { stone: 1, dirt: 1 });
  // the dirt forgets no report under 5 s old; from 5 s on the same block
  // is a new placement, and older reports go
  assert.equal(stone(4999), 1);
  assert.equal(stone(5000), 2);
  assert.equal(stone(10000), 3);
  assert.deepEqual([...builds.seen.keys()], ["0,64,0 stone"]);
});

test("without a notes file the notes start empty", () => {
  files.delete("none");
  assert.deepEqual(new PlayerBuilds({ file: "none" }).data, { notes: [] });
});

// a session ends 3 minutes after its last placement; only one of 8 or
// more placements is noted, and the 60 newest notes are kept
test("an ended session of 8 placements is noted with its place", () => {
  const builds = watcher(Array.from({ length: 60 }, (_, i) => ({ n: i })));
  for (let i = 0; i < 8; i++) addPlacement(builds.open,
    at("p1", i, 64, 0, "stone", 1));
  for (let i = 0; i < 7; i++) addPlacement(builds.open,
    at("p2", i, 64, 0, "stone", 2));
  addPlacement(builds.open, at("p3", 0, 64, 0, "stone", 3));
  builds.flush(4 * MINUTE - 1);
  assert.equal(builds.open.length, 3);
  builds.flush(5 * MINUTE);
  assert.deepEqual(builds.open.map((open) => open.player), ["p3"]);
  const notes = files.get("f1").notes;
  assert.equal(notes.length, 60);
  assert.deepEqual(notes[0], { n: 1 });
  assert.equal(notes[59].place, "place 4 0");
  assert.equal(notes[59].count, 8);
  assert.match(logged.at(-1), /^builds p1 built a path 8x1x1 near place/);
  files.delete("f1");
  builds.flush(9 * MINUTE);
  assert.equal(files.has("f1"), false);
});

const note = (kind, place) => ({ player: "p1", kind, place,
  size: { w: 1, d: 2, h: 3 }, palette: [["stone", 9]], features: {} });
const line = (kind, place) =>
  `- p1 built a ${kind} 1x2x3 near ${place}: stone 9`;

test("recent notes come newest first, none for no count", () => {
  const builds = watcher([note("path", "a"), note("building", "b"),
    note("decoration", "c")]);
  assert.deepEqual(builds.recent(2), [line("decoration", "c"),
    line("building", "b")].map((text) => text.slice(2)));
  for (const none of [0, -1, NaN]) assert.deepEqual(builds.recent(none), []);
});

test("a design gets the players' builds of its kind first", () => {
  const builds = watcher([note("path", "old"), note("building", "b"),
    note("decoration", "d"), note("path", "new")]);
  const taste = (description) => builds.taste(description).split("\n");
  assert.deepEqual(taste("a garden Path"), ["", "", "How the players " +
    "build here (follow their taste in blocks and details):",
  line("path", "new"), line("path", "old"), line("decoration", "d")]);
  assert.deepEqual(taste("small house").slice(3), [line("building", "b"),
    line("path", "new"), line("decoration", "d")]);
  for (const one of ["two Fountains", "benches", "an arch", "a well"]) {
    assert.deepEqual(taste(one).slice(3), [line("decoration", "d"),
      line("path", "new"), line("building", "b")]);
  }
  assert.deepEqual(taste("a well-lit house"), taste("small house"));
});

test("without notes a design gets nothing of the players' builds", () =>
  assert.equal(watcher().taste("road"), ""));

test("the design prompt carries the players' taste when there is one",
  async () => {
    const npc = { ...constructionMethods, name: "N1", cfg: { llm: {} },
      say: async () => {}, ctx: { behaviors: {},
        playerBuilds: watcher([note("building", "b")]) } };
    await assert.rejects(npc.designBuild("small house", "p1"),
      /design plan failed/);
    assert.equal(design, `Design: small house${npc.ctx.playerBuilds
      .taste("small house")}`);
    assert.match(design, /\n- p1 built a building 1x2x3 near b/);
    delete npc.ctx.playerBuilds;
    await assert.rejects(npc.designBuild("small house", "p1"));
    assert.equal(design, "Design: small house");
  });
