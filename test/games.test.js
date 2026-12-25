// Soccer: who plays on which side, and where the NPCs run.
const test = require("node:test"), assert = require("node:assert/strict");
const { lineUp, positions, kick, toPitch } =
  require("../lib/soccerplan");

const npcs = (...names) => names.map((name) => ({ name }));
const names = (side) => side.map(({ name }) => name);

test("four NPCs play two against two, and a player gets two of them", () => {
  const four = npcs("Qwen", "Mistral", "Glimmer", "Gemini");
  const alone = lineUp(undefined, four);
  assert.deepEqual([names(alone.north), names(alone.south)],
    [["Qwen", "Glimmer"], ["Mistral", "Gemini"]]);
  const { north, south } = lineUp("Steve", four);
  assert.deepEqual([names(north), names(south)],
    [["Steve", "Mistral", "Gemini"], ["Qwen", "Glimmer"]]);
  assert.equal(north[0].human, true);
  assert.equal(south[0].ai, four[0]);
});

test("a player and one NPC play against each other", () => {
  const { north, south } = lineUp("Steve", npcs("Qwen"));
  assert.deepEqual([names(north), names(south)], [["Steve"], ["Qwen"]]);
});

test("the nearest NPC goes behind the ball, the other covers its goal",
  () => {
    const side = [{ name: "Steve", human: true }, { name: "Qwen", ai: {} },
      { name: "Mistral", ai: {} }, { name: "Gone", ai: {} }];
    const where = { Steve: { x: 0, z: 161 }, Qwen: { x: 20, z: 150 },
      Mistral: { x: 6, z: 160 } };
    const run = (goalZ) => Object.fromEntries([...positions(side,
      { x: 8, z: 160 }, goalZ, where)]
      .map(([{ name }, spot]) => [name, spot]));
    // the north goal is at z 178, the south goal at z 144
    assert.deepEqual(run(178), { Mistral: { x: 8.5, z: 159.3 },
      Qwen: { x: 4, z: 152 } });
    assert.deepEqual(run(144), { Mistral: { x: 8.5, z: 161.7 },
      Qwen: { x: 4, z: 169 } });
  });

test("an NPC kicks at the goal, and past a player who stands there", () => {
  const ball = { x: 0, z: 161 }, at = (x, z) => ({ x: x + 0.5, z: z + 0.5 });
  assert.deepEqual(kick(ball, 178, [at(0, 160)]), { vx: 0, vz: 1 });
  assert.deepEqual(kick(ball, 144, [at(0, 162)]), { vx: 0, vz: -1 });
  assert.deepEqual(kick(ball, 178, [at(0, 162)]), { vx: 1, vz: 1 });
  assert.deepEqual(kick(ball, 178, [at(0, 162), at(1, 162)]),
    { vx: -1, vz: 1 });
  assert.deepEqual(kick(ball, 178, [-1, 0, 1].map((x) => at(x, 162))),
    { vx: 0, vz: 1 }, "no way through");
  assert.deepEqual(kick({ x: 2, z: 161 }, 178, [at(2, 162)]),
    { vx: -1, vz: 1 }, "past them on the side of the middle");
  // from the side it goes to the middle
  assert.deepEqual(kick({ x: 20, z: 161 }, 178, []), { vx: -1, vz: 1 });
});

test("an NPC walks to the pitch, and hops when that takes too long",
  async () => {
    const run = async (walkRouteInner) => {
      const did = [];
      const ai = { cancel: false,
        bot: { pathfinder: { setGoal: () => did.push("stop") } },
        standOn: async ({ x }) => did.push(`hop ${x}, ${ai.cancel}`),
        walkRouteInner };
      await toPitch(ai, { x: 6, y: 69, z: 158 }, 20);
      return did;
    };
    assert.deepEqual(await run(async () => "walked"), []);
    assert.deepEqual(await run(async () => { throw new Error("no way"); }),
      ["stop", "hop 6, false"]);
    // walks until it is told to stop
    assert.deepEqual(await run(async function walk() {
      while (!this.cancel) await new Promise((done) => setTimeout(done, 5));
    }), ["stop", "hop 6, false"]);
  });

test("an NPC that is lost on its way does not stop the game", async () => {
  const lost = { name: "Qwen", cancel: false, bot: {},
    walkRouteInner: async () => { throw new Error("gone"); } };
  await toPitch(lost, { x: 6, y: 69, z: 158 }, 20);
  assert.equal(lost.cancel, false);
});
