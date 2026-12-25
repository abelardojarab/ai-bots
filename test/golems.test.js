// The town guard: who stands where, and what is done for it.
const test = require("node:test"), assert = require("node:assert/strict");
const { Golems, IRON } = require("../lib/golems");

const POSTS = [{ name: "the gate", x: 0, z: 0 },
  { name: "the market", x: 100, z: 0 }];
const uuid = (number) => `00000000-0000-0000-0000-00000000000${number}`;

// Returns a guard of golems ([{ id, x, guard, health }]) with iron in
// the storehouse, and what it sends and stores back.
// loaded(x) returns whether the post at x is; silent matches the commands
// the server does not answer; posts replaces POSTS; street is whether the
// routes know one; grid is whether they are loaded.
function town({ golems = [], iron = 0, patrols = 0, loaded = () => true,
  summon = "Summoned new Iron Golem", silent = /^$/, posts = POSTS,
  street = true, grid = true }) {
  const sent = [], back = [];
  const io = { rcon: async (command) => {
    if (silent.test(command)) return null;
    if (command.startsWith("execute as @e")) {
      const listed = golems.filter(({ guard }) =>
        guard || !command.includes("tag=town_guard"));
      return listed.map(({ id }) => `data: [I; 0, 0, 0, ${id}]`).join("");
    }
    if (/Pos$/.test(command)) {
      const { x } = golems.find(({ id }) => command.includes(uuid(id)));
      return x === null ? "No entity was found" : `[${x}d, 69.0d, 0.5d]`;
    }
    if (command.startsWith("execute if loaded")) {
      return loaded(Number(command.split(" ")[3])) ? "Test passed"
        : "Test failed";
    }
    if (/Health$/.test(command)) {
      const golem = golems.find(({ id }) => command.includes(uuid(id)));
      return `Iron Golem has the following entity data: ${
        golem.health ?? 100}.0f`;
    }
    sent.push(command);
    return command.startsWith("summon") ? summon : "";
  } };
  const deps = { state: {}, saveState() {},
    behaviors: { defense: { posts, patrols } },
    cityBoxes: () => [{ x1: -50, z1: -50, x2: 150, z2: 50 }],
    routes: { hasGrid: () => grid, idx: () => 0, grid: { y: [69] },
      nearestWalkable: (x, z, radius, y, wide) => {
        assert.ok(grid, "asked without a grid");
        assert.deepEqual([radius, wide], [12, true]);
        return street ? { x, z } : null;
      } },
    inventory: {
      withdraw: async (_, count) => {
        const taken = Math.min(count, iron);
        iron -= taken;
        return { taken };
      },
      deposit: async (_, count) => {
        back.push(count);
        iron += count;
      } } };
  return { guard: new Golems(deps, io), sent, back, state: deps.state };
}
const about = (sent, id) => sent.filter((line) => line.includes(uuid(id)))
  .map((line) => line.replaceAll(uuid(id), "X"));
const KEEP = "data merge entity X {PersistenceRequired:1b}";

test("a guard near its post stays, one that strayed is sent back",
  async () => {
    const { guard, sent } = town({ golems: [
      { id: 1, x: 15.5, guard: true }, { id: 2, x: 60.5, guard: true }] });
    assert.match(await guard.muster(),
      /^town guard: 2 of 2 .*\(1 sent [^;]* 0 repaired\)$/);
    assert.deepEqual(about(sent, 1), [KEEP]);
    assert.deepEqual(about(sent, 2), [KEEP, "tp X 100.5 69 0.5"]);
  });

test("a post without a guard gets a free golem, else a new one", async () => {
  const { guard, sent, back } = town({ golems: [{ id: 3, x: 2.5 }],
    iron: IRON });
  assert.match(await guard.muster(), /2 of 2 .*1 recruited, 1 built/);
  assert.deepEqual(about(sent, 3), ["tag X add town_guard", KEEP]);
  assert.match(sent.find((line) => /^summon/.test(line)),
    /^summon minecraft:iron_golem 100\.5 69 0\.5 .*Tags:\["town_guard"\]/);
  assert.deepEqual(back, []);
});

test("without enough iron none is built, and the iron goes back",
  async () => {
    const none = town({ iron: 0 });
    await none.guard.muster();
    assert.deepEqual(none.back, []);
    const poor = town({ iron: IRON - 1 });
    assert.match(await poor.guard.muster(), /0 of 2/);
    assert.deepEqual(poor.sent, []);
    assert.deepEqual(poor.back, [IRON - 1, IRON - 1]);
    const failed = town({ iron: IRON, summon: "Unable to summon" });
    await failed.guard.muster();
    assert.deepEqual(failed.back, [IRON, IRON]);
  });

test("a post out of sight or without a street builds nothing", async () => {
  for (const where of [{ loaded: () => false }, { street: false },
    { grid: false }]) {
    const { guard, sent } = town({ iron: 99, ...where });
    assert.match(await guard.muster(), /0 of 2/);
    assert.deepEqual(sent, []);
  }
});

test("without an answer from the server nothing is changed", async () => {
  for (const silent of [/UUID$/, /tag=town_guard/, /Pos$/]) {
    const { guard, sent, state } = town({ iron: 99, silent,
      golems: [{ id: 1, x: 0.5, guard: true }] });
    assert.equal(await guard.muster(), "the golems could not be counted");
    assert.deepEqual([sent, state], [[], {}]);
  }
});

test("without guard posts nothing is changed", async () => {
  const { guard, sent } = town({ iron: 99, posts: [] });
  assert.equal(await guard.muster(), "no guard posts");
  assert.deepEqual(sent, []);
});

test("a golem that is gone since holds no post", async () => {
  const { guard, sent } = town({ golems: [{ id: 1, x: null, guard: true },
    { id: 2, x: 0.5, guard: true }, { id: 3, x: 100.5 }] });
  assert.match(await guard.muster(), /2 of 2 .*1 recruited/);
  assert.deepEqual(about(sent, 1), []);
});

test("a guard of a post out of sight stays a guard", async () => {
  const { guard, sent } = town({ loaded: (x) => x === 0, golems: [
    { id: 1, x: 0.5, guard: true }, { id: 2, x: 30.5, guard: true }] });
  assert.match(await guard.muster(), /1 of 2/);
  assert.deepEqual(about(sent, 2), []);
});

test("a weak guard is repaired, and one too many is let go", async () => {
  const { guard, sent } = town({ iron: 1, golems: [
    { id: 1, x: 0.5, guard: true, health: 69 },
    { id: 2, x: 100.5, guard: true, health: 70 },
    { id: 4, x: 40.5, guard: true }, { id: 5, x: 41.5 }] });
  assert.match(await guard.muster(), /1 repaired/);
  assert.deepEqual(about(sent, 5), [], "no guard");
  assert.deepEqual(about(sent, 1), [KEEP,
    "data merge entity X {Health:100f}"]);
  assert.deepEqual(about(sent, 2), [KEEP]);
  assert.deepEqual(about(sent, 4), ["tag X remove town_guard"]);
  const poor = town({ iron: 0, golems: [
    { id: 1, x: 0.5, guard: true, health: 1 }] });
  assert.match(await poor.guard.muster(), /0 repaired/);
});

test("patrols go where the most blocks were dropped, then move on", () => {
  const { guard, state } = town({});
  const now = 1e10;
  guard.sighted({ x: 99, z: 3 }, now - 25 * 3600000);
  assert.deepEqual(guard.posts(now).map(({ blocks }) => blocks), [0, 0]);
  guard.sighted({ x: 99, z: 3 }, now);
  assert.equal(state.endermanBlocks.length, 1, "the old one is forgotten");
  const posts = guard.posts(now);
  assert.deepEqual(posts.map(({ blocks }) => blocks), [0, 1]);
  const names = (run) => guard.patrols(posts, 1, run)
    .map(({ name }) => name);
  assert.deepEqual(names(0), ["the market"]);
  assert.deepEqual(names(1), ["the gate"]);
  assert.deepEqual(names(2), ["the market"]);
});

test("the last 200 dropped blocks are remembered", () => {
  const { guard, state } = town({});
  for (let index = 0; index < 300; index++) guard.sighted({ x: 0, z: 0 });
  assert.equal(state.endermanBlocks.length, 200);
});

test("the first patrol goes to the most troubled post", async () => {
  const { guard, sent } = town({ patrols: 1, golems: [
    { id: 1, x: 0.5, guard: true }, { id: 2, x: 99.5, guard: true },
    { id: 3, x: 30.5, guard: true }] });
  guard.sighted({ x: 100, z: 0 });
  assert.match(await guard.muster(), /3 of 3 .*blocks near the market$/);
  assert.deepEqual(about(sent, 3), [KEEP, "tp X 100.5 69 0.5"]);
});

test("a recruit goes to the loaded post with the fewest golems", async () => {
  const at = (id, x) => ({ id, x });
  const near = town({ golems: [at(1, 1), at(2, 50)] });
  assert.equal(await near.guard.recruit(uuid(2)), "on guard at the market");
  assert.deepEqual(near.sent, [`tag ${uuid(2)} add town_guard`,
    `data merge entity ${uuid(2)} {PersistenceRequired:1b}`,
    `tp ${uuid(2)} 100.5 69 0.5`]);
  const alone = town({ golems: [at(1, 1)] });
  assert.equal(await alone.guard.recruit(uuid(1)), "on guard at the gate");
  const half = town({ golems: [at(1, 1)], loaded: (x) => x === 0 });
  assert.equal(await half.guard.recruit(uuid(2)), "on guard at the gate");
  const none = town({ street: false });
  assert.equal(await none.guard.recruit(uuid(1)), null);
});
