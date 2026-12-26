// Which cells laying a path (buildPathAlong()) hands on to be saved.
const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../lib/core");
let saved;
core.rcon = async () => "";
const { TownContext, setGlobalContext } = require("../lib/context");
const { movementMethods } = require("../lib/npc/movement");

// Lays a path over x 0 to 2, where the ground is as given.
function lay(...ground) {
  saved = [];
  setGlobalContext(new TownContext({ insideCity: () => true,
    freeRoam: () => false,
    works: { addPathCells: async (cells) => saved.push(cells) },
    team: { blockAt: (x, y) => {
      if (ground[x] === "lost") throw new Error("lost");
      return { name: y === 68 ? ground[x] : "air" };
    } } }));
  return movementMethods.buildPathAlong.call({ bot: { swingArm: () => {} } },
    [0, 1, 2].map((x) => ({ x, y: 69, z: 5 })));
}

// Each write takes the lock that others wait for.
test("a stretch is saved in one write", async () => {
  assert.equal(await lay("dirt", "stone", "grass_block"), 2);
  assert.deepEqual(saved, [[[0, 68, 5], [2, 68, 5]]]);
});

// The blocks are in the world, so the file must have them.
test("what was laid before a failure is saved", async () => {
  await assert.rejects(lay("dirt", "lost", "dirt"), /lost/);
  assert.deepEqual(saved, [[[0, 68, 5]]]);
});

test("nothing is written when nothing was laid", async () => {
  assert.equal(await lay("stone", "stone", "stone"), 0);
  assert.deepEqual(saved, []);
});
