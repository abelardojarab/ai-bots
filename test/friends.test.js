// The NPCs' cat friends.
const test = require("node:test"), assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const sent = [];
let noId = null;   // answers instead of an NPC's id
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none, sleep: async () => {},
  rcon: async (command) => {
    sent.push(command);
    return command.endsWith(" UUID") 
      ? noId?.() ?? "[I; 0, 0, 0, 1]" : "";
  } } };
const ME = "00000000-0000-0000-0000-000000000001";
const HOUR = 60 * 60 * 1000;
const { TownContext, setGlobalContext, getContext } = require("../lib/context");
const { methods } = require("../lib/npc");
const { outingAsked } = require("../lib/npc/outings");

const cat = (uuid, x, more) => ({ uuid, type: "cat", name: uuid,
  pos: { x, y: 69, z: 0 }, ...more });

// Returns an NPC at 0 69 0 in a town with cats, a storehouse and friends:
// its cat ([uuid, when it was seen]). A cat is tame after it got tameAfter
// fish, and then owner's. owners: cat -> who has it before.
function visitor({ cats = [], stock = { cod: 9, salmon: 9 }, friend,
  tameAfter = 2, reach = 1, owner = ME, owners = {} } = {}) {
  sent.length = 0;
  noId = null;
  const did = [], work = [], state = {}, live = new Set(
    cats.map(({ uuid }) => uuid));
  if (friend) state.cats = { Qwen: { uuid: friend[0], seen: friend[1] } };
  let fed = 0;
  const animals = { list: () => cats, updated: [],
    update: (uuid, change) => animals.updated.push([uuid, change]),
    readOne: async (uuid) => (live.has(uuid) ? { pos: { x: 1, y: 69, z: 0 },
      owner: owners[uuid] ?? (fed >= tameAfter ? owner : null) } : null) };
  const inventory = {
    withdraw: async (item, count) => {
      const taken = Math.min(count, stock[item] ?? 0);
      stock[item] -= taken;
      return { taken };
    },
    deposit: async (item, count) => {
      assert.ok(count > 0);
      stock[item.split(":")[1]] += count;
    } };
  let saves = 0;
  setGlobalContext(new TownContext({ animals, inventory, state,
    team: { addWork: (entry) => work.push(entry) },
    saveState: () => { saves++; }, behaviors: {} }));
  const bot = { entity: { position: new Vec3(0, 69, 0) }, entities: {},
    lookAt: async () => {}, swingArm: () => did.push("stroke"),
    setControlState: (key, on) => { bot[key] = on; },
    useOn: ({ uuid }) => {
      assert.ok(bot.sneak, "a cat runs from who does not sneak");
      did.push(`fish for ${uuid}`);
      fed++;
    } };
  for (const { uuid } of cats) {
    bot.entities[uuid] = { uuid, position: new Vec3(reach, 69, 0) };
  }
  const npc = { ...methods, name: "Qwen", bot, say: async () => {},
    walkRoute: async () => did.push("walk"), hold: async (item) =>
      did.push(`hold ${item}`), tryGoto: async () => {
      bot.sneak = false;   // as the pathfinder does
      await new Promise((resolve) => setTimeout(resolve, 80));
      did.push(bot.sneak ? "sneak" : "run");
      bot.sneak = false;
    },
    goFishing: async () => { did.push("go fishing"); return "fished"; } };
  return { npc, did, work, live, state, stock, animals,
    saves: () => saves };
}

test("an NPC feeds the nearest stray cat until it is tame", async () => {
  const { npc, did, work, state, stock, animals, saves } = visitor({ cats: [
    cat("far", 50), cat("near", -5), cat("owned", 1, { tame: true }),
    cat("wolf", 0, { type: "wolf" }), cat("lost", 0, { pos: null })] });
  assert.equal(outingAsked("feed the cat"), null);
  getContext(npc).behaviors.leisure = { spots: Array.from({ length: 99 },
    () => ({ name: "bench", x: 0, z: 0 })) };
  assert.equal(npc.pickLeisure("cat").name, "cats");
  assert.equal(npc.pickLeisure("my cat ").name, "cats");
  assert.equal(outingAsked("make friends with the kitties"), "cats");
  assert.equal(await npc.leisure({ text: outingAsked("befriend a cat") }),
    "befriended a cat");
  assert.deepEqual(did, ["walk", "hold cod", "sneak", "fish for near",
    "sneak", "fish for near", "hold air"]);
  assert.equal(state.cats.Qwen.uuid, "near");
  assert.ok(Date.now() - state.cats.Qwen.seen < HOUR);
  assert.equal(saves(), 1);
  assert.deepEqual(stock, { cod: 7, salmon: 9 }, "the rest is back");
  assert.deepEqual(animals.updated, [["near",
    { tame: true, ownerName: "Qwen" }]]);
  assert.ok(sent.includes("team join npc_pets near"));
  assert.equal(sent.filter((command) => /^execute at near run particle /
    .test(command)).length, 1);
  assert.deepEqual(work, [{ by: "Qwen", type: "leisure", x: 0, z: 0,
    label: "cats: befriended a cat", status: "done" }]);
  assert.deepEqual([npc.bot.sneak, npc.busy], [false, null]);
});

test("a cat friend is visited, and replaced when lost for a day",
  async () => {
    const cats = [cat("near", 5), cat("friend", 40, { tame: true })];
    const visit = visitor({ cats, friend: ["friend", 5] });
    assert.equal(await visit.npc.befriendCat(), "visited its cat");
    assert.deepEqual([visit.did.at(-1), visit.stock.cod], ["stroke", 9]);
    assert.equal(sent.filter((command) => /heart/.test(command)).length, 1);
    assert.ok(Date.now() - visit.state.cats.Qwen.seen < HOUR);
    assert.equal(visit.saves(), 1);

    const away = visitor({ cats, friend: ["friend", 5], reach: 9 });
    assert.equal(await away.npc.befriendCat(), "the cat was out of reach");
    assert.ok(!away.did.includes("stroke"));

    const unseen = visitor({ cats, friend: ["gone",
      Date.now() - 23 * HOUR] });
    assert.equal(await unseen.npc.befriendCat(), "its cat is out of sight");
    assert.equal(unseen.state.cats.Qwen.uuid, "gone");
    const lost = visitor({ cats, friend: ["gone", Date.now() - 25 * HOUR] });
    assert.equal(await lost.npc.befriendCat(), "befriended a cat");
    assert.equal(lost.state.cats.Qwen.uuid, "near");
  });

test("a cat that somebody has or is after is left alone", async () => {
  const cats = [cat("near", 5), cat("next", 9)];
  const taken = visitor({ cats, owners: { near: "a player" } });
  await taken.npc.befriendCat();
  assert.equal(taken.state.cats.Qwen.uuid, "next");
  taken.live.delete("near");
  assert.equal((await taken.npc.strayCat()), null, "one tame, one gone");
  // tamed by somebody else in the meantime
  const beaten = visitor({ cats, owner: "a player" });
  assert.equal(await beaten.npc.befriendCat(), "no cat was won over");
  assert.deepEqual([beaten.state.cats, beaten.stock.cod], [{}, 7]);
  // two NPCs at once
  const both = visitor({ cats });
  const second = { ...both.npc, name: "Mistral" };
  await Promise.all([both.npc.befriendCat(), second.befriendCat()]);
  assert.deepEqual([both.state.cats.Qwen.uuid, both.state.cats.Mistral.uuid],
    ["near", "next"]);
  const later = visitor({ cats });
  await later.npc.befriendCat();
  assert.equal(later.state.cats.Qwen.uuid, "near", "free again");
});

test("without cod it is salmon, without fish it goes fishing", async () => {
  const cats = [cat("near", 5)];
  const salmon = visitor({ cats, stock: { cod: 0, salmon: 3 } });
  await salmon.npc.befriendCat();
  assert.deepEqual(salmon.stock, { cod: 0, salmon: 1 });
  const none = visitor({ cats, stock: {} });
  assert.equal(await none.npc.befriendCat(), "fished");
  assert.deepEqual(none.did, ["go fishing"]);
  const noCats = visitor();
  await noCats.npc.befriendCat();
  assert.deepEqual([noCats.did, noCats.stock.cod], [[], 9]);
});

test("cats are one of the places for a break, others being near", (t) => {
  const { npc } = visitor();
  getContext(npc).behaviors.leisure = { spots: [
    { name: "bench", x: 0, z: 0 }] };
  t.mock.method(Math, "random", () => 0.99);
  assert.equal(npc.pickLeisure("").name, "cats");
});

test("after a failure the fish is back and the cat is free", async () => {
  const cats = [cat("near", 5)], failing = visitor({ cats });
  const { animals } = failing, { readOne } = animals;
  animals.readOne = async () => { throw new Error("no connection"); };
  await assert.rejects(failing.npc.befriendCat(), /no connection/);
  assert.deepEqual(failing.work.map(({ label }) => label),
    ["cats: something went wrong"]);
  animals.readOne = readOne;
  noId = () => "";
  assert.equal(await failing.npc.befriendCat(), "no cat was won over");
  noId = () => { throw new Error("no answer"); };
  await assert.rejects(failing.npc.befriendCat(), /no answer/);
  assert.equal(failing.stock.cod, 9);
  assert.ok(!failing.did.includes("walk"));
  const hungry = visitor({ cats, stock: {} });
  const second = { ...hungry.npc, name: "Mistral" };
  let feeding, done;
  second.fishForCats = async () => ({ item: "cod", count: 1 });
  second.feedUntilTame = () => new Promise((resolve) => { done = resolve; });
  hungry.npc.goFishing = async () => {
    feeding = second.befriendCat();
    await new Promise((resolve) => setImmediate(resolve));
  };
  await hungry.npc.befriendCat();
  assert.ok(done, "others may go to it meanwhile");
  assert.equal(await hungry.npc.strayCat(), null, "and keep it");
  done(false);
  await feeding;
  hungry.npc.fishForCats = async () => { throw new Error("no way"); };
  await assert.rejects(hungry.npc.befriendCat(), /no way/);
  const next = visitor({ cats });
  assert.equal(await next.npc.befriendCat(), "befriended a cat", "free");
});

test("a cat that will not be tamed or caught is let go", async () => {
  const cats = [cat("near", 5)];
  const shy = visitor({ cats, tameAfter: 99 });
  await shy.npc.befriendCat();
  assert.equal(shy.did.filter((what) => /^fish/.test(what)).length, 6);
  assert.deepEqual([shy.state.cats, shy.stock.cod], [{}, 3]);
  const gone = visitor({ cats });
  gone.npc.walkRoute = async () => gone.live.delete("near");
  await gone.npc.befriendCat();
  assert.deepEqual([gone.did, gone.stock.cod], [["hold cod", "hold air"], 9]);
  const fast = visitor({ cats, reach: 9 });
  await fast.npc.befriendCat();
  assert.deepEqual([fast.state.cats, fast.stock.cod], [{}, 9]);
  assert.equal(fast.did.filter((what) => what === "walk").length, 3);
  const called = visitor({ cats, tameAfter: 99 });
  called.npc.bot.useOn = () => { called.npc.cancel = true; };
  const said = [];
  called.npc.say = async (text) => said.push(text);
  await called.npc.befriendCat();
  assert.equal(called.stock.cod, 8);
  assert.deepEqual([said, called.work.map(({ status }) => status)],
    [[], ["stopped"]]);
  const stopped = visitor({ cats });
  stopped.npc.cancel = true;
  await stopped.npc.befriendCat();
  assert.deepEqual(stopped.did, ["hold cod", "hold air"]);
});
