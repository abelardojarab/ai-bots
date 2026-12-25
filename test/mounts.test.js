// The town's boats and riding horse: where they fit, how they are kept in
// place and steered, and an NPC's round trip.
const test = require("node:test"), assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const sent = [], work = [];
let answer = () => "";
const rcon = async (command) => {
  sent.push(command);
  return answer(command);
};
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none, sleep: async () => {},
  rcon } };
const { Mounts, afloat, onGround } = require("../lib/mounts");
const { TownContext, setGlobalContext } = require("../lib/context");
const { methods } = require("../lib/npc");
const { outingAsked } = require("../lib/npc/outings");
const behaviors = require("../config/behaviors.json");

const UUID = "00000001-0000-0002-0000-000000000003";
const SPARE = "00000001-0000-0002-0000-000000000004";
const entity = (last) => `Boat has: [I; 1, 2, 0, ${last}]`;
const BOAT = { name: "the boat", aliases: ["boat"], type: "oak_boat",
  tag: "b", at: [2, 62.5, 2], yaw: 90, from: [2, 63, 4], speed: 20,
  tour: [[10, 2]] };
const HORSE = { ...BOAT, name: "the horse", type: "horse", tag: "h",
  at: [2, 69, 2], post: [2, 69, 0] };

// Returns a town with places; replies: [pattern, reply] of its server.
function town(places, replies, stock = {}, human = false) {
  sent.length = work.length = 0;
  answer = (command) =>
    replies.find(([pattern]) => pattern.test(command))?.[1] ?? "";
  const context = new TownContext({ behaviors: { mounts: { places } },
    carts: { humanNear: async () => human }, team: { addWork: (entry) =>
      work.push(entry) }, inventory: { deposit: async (id, count) => {
      stock[id.split(":")[1]] += count;
    }, withdraw: async (id, count) => {
      const taken = Math.min(count, stock[id] ?? 0);
      stock[id] -= taken;
      return { taken };
    } } });
  context.mounts = new Mounts(context);
  setGlobalContext(context);
  return context.mounts;
}
const LOADED = [/if loaded 2 6[29] 2$/, "Test passed"];
const FOUND = [/get entity @s UUID/, entity(3)];
const did = (pattern) => sent.filter((command) => pattern.test(command));

test("a boat fits on open water only", () => {
  const sea = (changes = {}) => (x, y, z) => changes[`${x},${y},${z}`]
    ?? (y <= 62 ? "water" : "air");
  assert.equal(afloat(sea(), 2, 62.5, 2), 62.5);
  for (const place of ["1,62,1", "2,62,2", "2,63,1", "1,64,2"]) {
    assert.equal(afloat(sea({ [place]: "stone" }), 2, 62.5, 2), null);
  }
  assert.equal(afloat(sea({ "3,62,2": "stone" }), 2, 62.5, 2), 62.5);
  // it is 1.4 blocks wide
  assert.equal(afloat(sea({ "3,62,2": "stone" }), 2.5, 62.5, 2), null);
  const post = sea({ "2,62,2": "oak_log" });
  assert.equal(afloat(post, 2.5, 62.5, 2.5), null, "under its middle");
  assert.equal(afloat(() => undefined, 2, 62.5, 2), null);
});

test("a horse steps one block up or down, over nothing it breaks", () => {
  const ground = (changes = {}) => (x, y, z) => changes[`${x},${y},${z}`]
    ?? (y <= 68 ? "stone" : "air");
  const go = (changes) => onGround(ground(changes), 2, 69, 2);
  assert.equal(go(), 69);
  assert.equal(go({ "1,69,1": "stone" }), 70);
  assert.equal(onGround(ground(), 2, 70, 2), 69);
  assert.equal(onGround(ground(), 2, 71, 2), null, "two down");
  assert.equal(go({ "1,69,1": "stone", "1,70,1": "stone" }), null);
  assert.equal(go({ "1,71,1": "stone" }), null, "no headroom");
  for (const name of ["farmland", "water", "oak_fence"]) {
    assert.equal(go({ "2,68,2": name }), null, name);
  }
  assert.equal(go({ "1,69,2": "poppy" }), 69);
  const deep = (x, y) => (y <= -61 ? "stone" : "air");
  assert.equal(onGround(deep, 2, -60, 2), -60);
  assert.equal(onGround(() => undefined, 2, 69, 2), null);
});

test("a lost boat is replaced from the storehouse, or its planks",
  async () => {
    const summons = async (stock) => {
      let made = false;
      const mounts = town([BOAT], [LOADED], stock);
      const reply = answer;
      answer = (command) => {
        if (/^summon/.test(command)) made = true;
        return made && FOUND[0].test(command) ? FOUND[1] : reply(command);
      };
      const uuid = await mounts.tend(BOAT);
      return [uuid, did(/^summon/)];
    };
    const command = "summon minecraft:oak_boat 2.0 62.5 2.0 "
      + '{Tags:["b"],Rotation:[90f,0f]}';
    const stock = { oak_boat: 1, oak_planks: 9 };
    assert.deepEqual(await summons(stock), [UUID, [command]]);
    assert.deepEqual(stock, { oak_boat: 0, oak_planks: 9 });
    assert.deepEqual(await summons(stock), [UUID, [command]]);
    assert.deepEqual(await summons(stock), [null, []], "4 planks left");
    assert.deepEqual(stock, { oak_boat: 0, oak_planks: 4 }, "kept");
    assert.equal(did(/^(tp|data get entity)/).length, 0);
  });

test("a lost horse is replaced by the nearest tame one", async () => {
  let tagged = false;
  const mounts = town([HORSE], [LOADED]);
  const reply = answer;
  answer = (command) => {
    if (/ run tag @e\[/.test(command)) tagged = true;
    return tagged && FOUND[0].test(command) ? FOUND[1] : reply(command);
  };
  assert.equal(await mounts.tend(HORSE), UUID);
  assert.deepEqual(did(/ run tag /), ["execute positioned 2.0 69.0 2.0 run "
    + "tag @e[type=minecraft:horse,nbt={Tame:1b},distance=..150,"
    + "sort=nearest,limit=1] add h"]);
  assert.equal(did(/saddle with minecraft:saddle/).length, 1);
  town([HORSE], [LOADED]);
  assert.equal(await mounts.tend(HORSE), null, "no tame one near");
});

test("one left elsewhere comes back, unless a player is there",
  async () => {
    const back = async (pos, human, place = BOAT, all = false) => {
      const mounts = town([place], [LOADED, FOUND, [/ Pos$/, pos]], {},
        human);
      await (all ? mounts.tendAll() : mounts.tend(place));
      return did(/^tp /);
    };
    const away = "[9.0d, 62.5d, 2.0d]";
    const home = [`tp ${UUID} 2.0 62.5 2.0 90 0`];
    assert.deepEqual(await back(away, false), home);
    assert.deepEqual(await back("[2.0d, 40.0d, 2.0d]", false), home);
    assert.deepEqual(await back(away, true), []);
    assert.deepEqual(await back("[2.5d, 62.4d, 2.0d]", false), []);
    assert.deepEqual(await back("Found no elements", false), home);
    // a horse may graze as far as its lead lets it, until it is ridden
    const grazes = "[7.0d, 69.0d, 2.0d]";
    assert.deepEqual(await back(grazes, false, HORSE, true), []);
    assert.equal((await back(grazes, false, HORSE)).length, 1);
    assert.equal((await back(away, false, BOAT, true)).length, 1);
  });

test("a horse is tied to its fence once", async () => {
  for (const [leash, ties] of [["[I; 2, 69, 0]", 0], ["{UUID: [I; 1, 2, "
    + "3, 4]}", 1], ["[I; 9, 69, 9]", 1], ["Found no elements", 1]]) {
    const mounts = town([HORSE], [LOADED, FOUND, [/ Pos$/,
      "[2.0d, 69.0d, 2.0d]"], [/ leash$/, leash]]);
    await mounts.tend(HORSE);
    assert.equal(did(/\{leash:\[I;2,69,0\]\}/).length, ties);
  }
});

test("nothing is done out of sight or while an NPC rides", async () => {
  const mounts = town([BOAT], []);
  assert.equal(await mounts.tend(BOAT), null);
  assert.equal(sent.length, 1);
  mounts.riders.set(BOAT.name, "Qwen");
  await mounts.tendAll();
  assert.equal(sent.length, 1);
  assert.equal(mounts.spots()[0].taken, true);
});

test("a second boat is taken away, a second horse goes free", async () => {
  const two = [FOUND[0], entity(3) + entity(4)];
  await town([BOAT], [LOADED, two]).tend(BOAT);
  assert.deepEqual(did(/^(kill|tag)/), [`kill ${SPARE}`]);
  await town([HORSE], [LOADED, two]).tend(HORSE);
  assert.deepEqual(did(/^(kill|tag)/), [`tag ${SPARE} remove h`]);
  await town([BOAT], [LOADED, two], {}, true).tend(BOAT);
  assert.deepEqual(did(/^(kill|tag)/), [], "a player sits in it");
});

test("the pens' round leaves the riding horse at its fence", async () => {
  const passed = [/as u if entity @s\[tag=h\]/, "Test passed"];
  assert.equal(await town([BOAT, HORSE], [passed]).isRidingHorse("u"), true);
  assert.equal(await town([BOAT, HORSE], []).isRidingHorse("u"), false);
  assert.equal(did(/tag=b/).length, 0);
  for (const [replies, moved] of [[[passed], 0], [[], 1]]) {
    const pen = { types: ["horse"], x1: 0, z1: 0, x2: 4, z2: 4, gate: [2, 0] };
    town([HORSE], [...replies, [/if entity @s\[tag=h\]/, replies.length
      ? "Test passed" : ""], FOUND, [/ Pos$/, "[9.0d, 69.0d, 9.0d]"]]);
    const { getContext } = require("../lib/context");
    const context = getContext({});
    context.behaviors.animalPens = { x: 2, y: 69, z: 2, pens: [pen] };
    context.team = { blockAt: () => null };
    assert.equal((await methods.tidyPens.call({ name: "Qwen" })).moved,
      moved);
  }
});

// Returns a bot on a boat over a sea with a rock at x = rock, and the
// moves it made.
function sailor(rock = Infinity) {
  const moves = [], _client = new EventEmitter();
  _client.write = (name, data) => moves.push({ name, ...data });
  return { moves, _client, entities: { 1: { uuid: UUID } },
    blockAt: ({ x, y }) => ({ name: x >= rock ? "stone"
      : y <= 62 ? "water" : "air" }), mount: () => moves.push("mount") };
}
const TRIP = { type: "oak_boat", speed: 20, stop: () => false };
const START = { x: 2, y: 62.5, z: 2 };

test("a boat is steered along its tour a step at a time", async () => {
  const bot = sailor();
  const result = await town([], []).drive(bot, START, [[10, 2], [10, 6]],
    TRIP);
  assert.equal(result, "there");
  assert.equal(bot.moves.length, 12);
  assert.deepEqual(bot.moves[0], { name: "vehicle_move", x: 3, y: 62.5,
    z: 2, yaw: -90, pitch: 0, onGround: false });
  const { x, z, yaw } = bot.moves.at(-1);
  assert.deepEqual([x, z, Math.abs(yaw)], [10, 6, 0]);
  const slow = sailor();
  await town([], []).drive(slow, START, [[2.5, 2]], { ...TRIP, speed: 7 });
  assert.deepEqual(slow.moves.map((move) => move.x), [2.35, 2.5]);
  assert.equal(bot._client.listenerCount("vehicle_move"), 0);
});

test("a horse is steered over a step, on the ground", async () => {
  const bot = sailor();
  bot.blockAt = ({ x, y }) => ({ name: y <= (x >= 5 ? 69 : 68) ? "stone"
    : "air" });
  assert.equal(await town([], []).drive(bot, { x: 2, y: 69, z: 2 }, [[8, 2]],
    { ...TRIP, type: "horse" }), "there");
  assert.deepEqual(bot.moves.map(({ y }) => y), [69, 69, 70, 70, 70, 70]);
  assert.ok(bot.moves.every(({ onGround: ground }) => ground));
});

test("a blocked way leads back, a stopped or stuck one ends", async () => {
  const mounts = town([], []);
  const blocked = sailor(8);
  assert.equal(await mounts.drive(blocked, START, [[4, 2], [12, 2]], TRIP),
    "turned back");
  assert.equal(blocked.moves.at(-1).x, 2);
  const bent = sailor(8);
  await mounts.drive(bent, START, [[2, 9], [12, 9]], TRIP);
  assert.ok(bent.moves.some(({ x, z }, move) => move > 12 && x === 2
    && z === 9), "the way it came");
  assert.ok(blocked.moves.every(({ x }) => x < 7.4));
  assert.equal(await mounts.drive(sailor(), START, [[10, 2]],
    { ...TRIP, stop: () => true }), "stopped");
  const shut = sailor(8), { blockAt } = shut;
  shut.blockAt = (at) => (shut.moves.length >= 5 && at.x < 6
    ? { name: "stone" } : blockAt(at));
  assert.equal(await mounts.drive(shut, START, [[12, 2]], TRIP), "stopped",
    "the way back is blocked too");
  const stuck = sailor(), { write } = stuck._client;
  stuck._client.write = (...move) => {
    write(...move);
    stuck._client.emit("vehicle_move", START);
  };
  assert.equal(await mounts.drive(stuck, START, [[10, 2]], TRIP), "stopped");
});

// Returns what an NPC said on a ride; state overrides parts of it.
async function ride(place, replies, state = {}) {
  const said = [], bot = Object.assign(sailor(), { useOn: () =>
    bot.moves.push("lead"), activateBlock: async () =>
    bot.moves.push("fence"), entity: { position: { x: 2.5, y: 63, z: 4.5 } },
  });
  const mounts = town([place], [LOADED, ...replies, FOUND,
    [/ Pos$/, `[${place.at.map((v) => `${v.toFixed(1)}d`).join(", ")}]`]]);
  const npc = { ...methods, name: "Qwen", bot,
    say: async (text) => said.push(text),
    walkRoute: async () => assert.equal(mounts.riders.get(place.name), "Qwen"),
    ...state };
  const spot = mounts.spots()[0];
  const result = await npc.leisure({ text: spot.name });
  return { result, said, bot, npc, mounts };
}
const ON = [/on passengers if entity @s\[name=Qwen\]/, "Test passed"];

test("an NPC rides a boat, gets off and is free again", async () => {
  const { result, said, bot, npc, mounts } = await ride(BOAT, [ON]);
  assert.equal(result, "rode the boat: there");
  assert.match(said.at(-1), /^That was a lovely ride/);
  assert.deepEqual(work.map(({ status, label }) => [status, label]),
    [["done", "ride with the boat: there"]]);
  assert.equal(bot.moves[0], "mount");
  assert.equal(did(/^ride Qwen mount/).length, 0);
  assert.deepEqual(bot.moves.slice(-2).map(({ inputs }) => inputs.shift),
    [true, false]);
  assert.deepEqual(did(/^(ride|tp) Qwen/), ["ride Qwen dismount",
    "tp Qwen 2.5 63 4.5"]);
  assert.equal(did(/if loaded/).length, 2, "it is put back after the ride");
  const moves = bot.moves.filter(({ name }) => name === "vehicle_move");
  assert.deepEqual([moves[7].x, moves.at(-1).x], [10, 2]);
  assert.deepEqual([npc.playing, npc.busy, mounts.riders.size],
    [false, null, 0]);
});

test("a horse is untied for the ride and tied after it", async () => {
  const at = { ...HORSE, from: [2, 63, 4], tour: [] };
  const { bot } = await ride(at, [ON]);
  assert.deepEqual(did(/leash$/)[1], `data remove entity ${UUID} leash`);
  assert.equal(did(/kill @e\[type=minecraft:leash_knot/).length, 1);
  assert.deepEqual(bot.moves.filter((move) => typeof move === "string"),
    ["mount", "lead", "fence"]);
  assert.deepEqual(did(/mainhand/).map((command) => command.split(":")[1]),
    ["lead", "air"]);
});

test("a ride that cannot start leaves the boat alone", async () => {
  const taken = [/on passengers if entity @s$/, "Test passed"];
  for (const [replies, state] of [[[taken, ON], {}],
    [[[FOUND[0], ""], ON], {}],
    [[ON], { bot: { entity: { position: { x: 90, y: 63, z: 4 } } },
      reachSmart: async () => false }]]) {
    const { result, said } = await ride(BOAT, replies, state);
    assert.equal(result, "ride failed");
    assert.match(said.at(-1), /couldn't get to the boat/);
  }
  const { result } = await ride(BOAT, []);
  assert.equal(result, "rode the boat: stopped", "it could not climb in");
  assert.equal(did(/^ride Qwen mount/).length, 1);
  assert.deepEqual(work.map(({ status }) => status), ["blocked"]);
  const sunk = sailor();
  sunk.entities = {};
  sunk.mount = ({ uuid }) => assert.fail(uuid);
  town([BOAT], [ON]);   // it has no position any more
  const npc = { ...methods, name: "Qwen", bot: sunk };
  assert.equal(await npc.tour(BOAT, UUID), "stopped");
  const cancelled = await ride(BOAT, [ON], { cancel: true,
    reachSmart: () => assert.fail("a player waits"),
    bot: { entity: { position: { x: 90, y: 63, z: 4 } } } });
  assert.equal(cancelled.result, "cancelled");
  assert.deepEqual(work.map(({ status, label }) => [status, label]),
    [["stopped", "ride with the boat: cancelled"]]);
  assert.equal(cancelled.said.length, 1);
});

test("an NPC on another floor climbs to the boat first", async () => {
  let climbed = 0;
  const { result } = await ride(BOAT, [ON], {
    reachSmart: async () => ++climbed });
  assert.deepEqual([result, climbed], ["rode the boat: there", 0]);
  const bot = Object.assign(sailor(), { entity: { position:
    { x: 2.5, y: 60, z: 4.5 } } });
  await ride(BOAT, [ON], { bot, reachSmart: async () => ++climbed });
  assert.equal(climbed, 1);
});

test("an NPC is free again when getting off fails", async () => {
  const npc = { ...methods, name: "Qwen", bot: sailor(), playing: false };
  town([BOAT], []);
  answer = (command) => {
    if (/dismount/.test(command)) throw new Error("no connection");
    return "";
  };
  await assert.rejects(npc.tour(BOAT, UUID), /no connection/);
  assert.equal(npc.playing, false);
});

test("a horse or fence out of sight is not tied", async () => {
  const bot = sailor();
  bot.useOn = () => assert.fail("nothing to tie");
  const npc = { ...methods, bot };
  await npc.tie(HORSE, "gone");
  bot.blockAt = () => null;
  await npc.tie(HORSE, UUID);
  assert.deepEqual(bot.moves, []);
});

test("a boat that another NPC has is not taken", async () => {
  const mounts = town([BOAT], []);
  const [spot] = mounts.spots();
  mounts.riders.set(BOAT.name, "Glimmer");
  let said;
  await methods.rideOut.call({ ...methods, name: "Qwen",
    say: async (text) => { said = text; } }, spot);
  assert.equal(said, "Glimmer has the boat now.");
  assert.equal(mounts.riders.get(BOAT.name), "Glimmer");
});

test("players who ask for a ride get the one they mean", () => {
  const { places } = behaviors.mounts, mounts = town(places, []);
  const npc = { ...methods, bot: { entity: { position: { x: 0, z: 0 } } } };
  const pick = (text) => npc.pickLeisure(outingAsked(text) ?? "").name;
  assert.equal(pick("take a boat ride"), "the harbour boat");
  assert.equal(pick("go out in the sea boat"), "the sea boat");
  assert.equal(pick("row the lake boat"), "the lake boat");
  assert.equal(pick("ride a horse"), "the riding horse");
  mounts.riders.set("the harbour boat", "Glimmer");
  assert.equal(pick("take a boat ride"), "the sea boat", "a free one");
  assert.equal(pick("ride the harbour boat"), "the harbour boat");
  for (const { name } of places) mounts.riders.set(name, "Glimmer");
  assert.equal(npc.pickLeisure("").name, "cats", "no ride is free");
  const { getContext } = require("../lib/context");
  getContext(npc).behaviors.leisure = { spots: [{ name: "boathouse",
    aliases: ["boat"], x: 0, z: 0 }] };
  assert.equal(pick("take a boat ride"), "boathouse", "not taken");
  mounts.riders.clear();
  mounts.riders.set("the harbour boat", "Glimmer");
  assert.equal(pick("take a boat ride"), "boathouse", "the first free one");
  for (const other of ["build a boat", "go tie the horse to the fence",
    "go hitch the horse", "tame a horse and ride it",
    "go home", "what a nice boat"]) assert.equal(outingAsked(other), null);
});

test("the settings name a fence, a tour and a tag for each", () => {
  const { places } = behaviors.mounts;
  assert.equal(new Set(places.map(({ tag }) => tag)).size, places.length);
  for (const { type, post, tour, at, from, yaw } of places) {
    assert.equal(typeof yaw, "number");
    assert.equal(type === "horse", Boolean(post));
    assert.ok(tour.every((point) => point.length === 2));
    const reach = Math.hypot(at[0] - from[0] - 0.5, at[2] - from[2] - 0.5);
    assert.ok(reach <= 3, "within reach");
  }
});
