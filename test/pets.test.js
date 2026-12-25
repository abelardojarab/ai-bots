const test = require("node:test");
const assert = require("node:assert/strict");
const { Pets, SPARE, LOST_MS, MAX_PETS } = require("../lib/pets");
const { Carts } = require("../lib/carts");

const NEAR = "00000001-0000-0002-0000-000300000004";
const OWN = Array.from({ length: MAX_PETS }, (_, index) =>
  `00000001-0000-0002-0000-00030000000${index + 4}`);
const FAR = "fffffffb-0000-0006-0000-000700000008";
const DOG = "Maple has the following entity data: ";
// the most pets one may have, and one more
const REPLY = [...OWN.map((_, index) => `[I; 1, 2, 3, ${index + 4}]`),
  "[I; -5, 6, 7, 8]"].map((ints) => DOG + ints).join("");

// Returns the commands sent, and an io that answers with the first of
// answers whose pattern matches, else "".
function server(answers) {
  const sent = [];
  return { sent, io: { rcon: async (command) => {
    sent.push(command);
    return answers.find(([pattern]) => pattern.test(command))?.[1] ?? "";
  } } };
}

test("the nearest five pets stay, any more sits down at home as a spare",
  async () => {
    const { sent, io } = server([[/tag=pet_mistral/, REPLY]]);
    const pets = new Pets({ state: {} }, io);
    assert.equal(await pets.keep("Mistral", "wolf",
      { x: 1, y: 70, z: 2 }, 5), "kept");
    assert.equal(pets.D.state.pets.Mistral, 5);
    assert.match(sent.find((line) => /tag=pet_mistral/.test(line)),
      /^execute at Mistral as .*sort=nearest\] run data get/);
    const about = (uuid) => sent.filter((line) => line.includes(uuid))
      .map((line) => line.replaceAll(uuid, "X"));
    const out = ["team join npc_pets X", "execute as X on vehicle if entity"
      + " @s[type=minecraft:minecart] run ride X dismount"];
    assert.equal(MAX_PETS, 5);
    for (const uuid of OWN) assert.deepEqual(about(uuid), out);
    assert.deepEqual(about(FAR), [...out, `tag X add ${SPARE}`,
      "tag X remove pet_mistral", "data merge entity X {Sitting:1b}",
      "tp X 1.5 70 2.5"]);
    assert.deepEqual(sent.slice(0, 2), ["team add npc_pets",
      "team modify npc_pets collisionRule never"]);
  });

test("a pet out of sight is replaced only when it is lost", async () => {
  const state = {}, pets = new Pets({ state }, server([]).io);
  assert.equal(await pets.keep("Qwen", "wolf", null, LOST_MS + 1),
    "lost", "an NPC that never had one");
  state.pets.Qwen = 1000;
  assert.equal(await pets.keep("Qwen", "wolf", null, LOST_MS + 1000),
    "missing");
  assert.equal(await pets.keep("Qwen", "wolf", null, LOST_MS + 1001),
    "lost");
});

test("without a home a copy sits down where it is", async () => {
  const { sent, io } = server([[/tag=pet_mistral/, REPLY]]);
  await new Pets({ state: {} }, io).keep("Mistral", "wolf", null);
  assert.ok(sent.includes(`data merge entity ${FAR} {Sitting:1b}`));
  assert.equal(sent.some((line) => /^tp/.test(line)), false);
});

// Returns Carts in a city of two boxes that overlap, with humans.
function city(io, humans, cell = { x: 9, z: 8 }, hasGrid = true) {
  return new Carts({ cityBoxes: () => [
    { x1: 0, z1: 0, x2: 9, z2: 9 }, { x1: 5, z1: 5, x2: 20, z2: 20 }],
  team: { humans: () => humans },
  routes: { hasGrid: () => hasGrid,
    nearestWalkable: (x, z, radius, y) => (y === 69 ? cell : null),
    idx: () => 0, grid: { y: [69] } } }, io);
}
const RIDER = [[/on passengers/, "Cow has the following entity data: "
  + "[I; 1, 2, 3, 4]"], [/Pos$/, "Cow has the following entity data: "
  + "[1.5d, 74.2d, 3.5d]"]];

test("an animal in a cart gets out, onto the ground, once", async () => {
  const { sent, io } = server(RIDER);
  assert.equal(await city(io, []).freeRiders(), 1);
  assert.deepEqual(sent.filter((line) => /^(ride|tp)/.test(line)),
    [`ride ${NEAR} dismount`, `tp ${NEAR} 9.5 69 8.5`]);
  assert.match(sent[0], /unless entity @s\[type=minecraft:player\]/);
});

test("with no street near, or none known, it only gets out", async () => {
  for (const [cell, hasGrid] of [[null, true], [undefined, false]]) {
    const { sent, io } = server(RIDER);
    assert.equal(await city(io, [], cell, hasGrid).freeRiders(), 1);
    assert.deepEqual(sent.filter((line) => /^(ride|tp)/.test(line)),
      [`ride ${NEAR} dismount`]);
  }
});

test("a rider that is gone by now is left out", async () => {
  const { sent, io } = server(RIDER.slice(0, 1));
  assert.equal(await city(io, []).freeRiders(), 0);
  assert.equal(sent.some((line) => /^(ride|tp)/.test(line)), false);
});

test("a rider beside the zero of an axis gets out too", async () => {
  const { io } = server([RIDER[0], [/Pos$/, "[1.2E-4d, 74.2d, 3.5d]"]]);
  assert.equal(await city(io, []).freeRiders(), 1);
});

test("a rider with a human player beside it stays in the cart", async () => {
  const { sent, io } = server([[/name=Abe,distance=\.\.6/, "Test passed"],
    ...RIDER]);
  assert.equal(await city(io, ["Kid", "Abe"]).freeRiders(), 0);
  assert.equal(sent.some((line) => /^(ride|tp)/.test(line)), false);
  assert.equal(await city(server(RIDER).io, ["Kid"]).freeRiders(), 1,
    "a player elsewhere does not matter");
});
