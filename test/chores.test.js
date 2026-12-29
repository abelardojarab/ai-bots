// Chores by hand: milking, shearing and fishing.
const test = require("node:test"), assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const sent = [];
let answer = () => "";
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  log: () => {}, readJSON: (file, none) => none, writeJSON() {},
  sleep: async () => {},
  rcon: async (command) => { sent.push(command); return answer(command); } } };
const { TownContext, setGlobalContext, getContext } = require("../lib/context");
const { methods } = require("../lib/npc");

const PENS = { x: 5, y: 69, z: 5, radius: 9, pens: [
  { types: ["cow"], x1: 0, z1: 0, x2: 5, z2: 7, gate: [2, 0] },
  { types: ["sheep"], x1: 5, z1: 0, x2: 9, z2: 7, gate: [7, 7] },
  { types: ["pig"], x1: 0, z1: 8, x2: 5, z2: 12, gate: [0, 10] },
  { types: ["goat"], x1: 0, z1: 8, x2: 5, z2: 12, gate: [5, 10] }] };

// Returns an NPC at 0 69 0 with a storehouse; the work it logs is in work.
function town(stock = {}, entities = []) {
  sent.length = 0;
  answer = () => "";
  const did = [], work = [];
  const inventory = { refresh: async () => {},
    count: (item) => stock[item] ?? 0,
    withdraw: async (item, count) => {
      const taken = Math.min(count, stock[item] ?? 0);
      stock[item] = (stock[item] ?? 0) - taken;
      return { taken };
    },
    deposit: async (id, count) => {
      const item = id.replace("minecraft:", "");
      stock[item] = (stock[item] ?? 0) + count;
      return count;
    } };
  setGlobalContext(new TownContext({ inventory, state: {},
    team: { addWork: (entry) => work.push(entry) }, behaviors: {
      animalPens: PENS,
      fishing: { at: [0, 69, 0], cast: [0, 62, -8] } } }));
  const bot = { entity: { position: new Vec3(0, 69, 0) },
    entities: Object.fromEntries(entities.map((one) => [one.uuid, one])),
    lookAt: async () => {}, useOn: ({ uuid }) => did.push(`use ${uuid}`),
    activateItem: () => did.push("reel in"), inventory: { items: () => [],
      emptySlotCount: () => 9 } };
  const npc = { ...methods, name: "Qwen", bot, say: async () => {},
    walkRoute: async ({ x, z }) => did.push(`walk ${x} ${z}`),
    hold: async (item) => did.push(`hold ${item}`) };
  return { npc, did, work, stock };
}

const animal = (name, uuid, x = 1) =>
  ({ name, uuid, position: new Vec3(x, 69, 0) });

test("cows are milked over the fence, a bucket each", async () => {
  const { npc, stock, did } = town({ bucket: 9 }, [animal("cow", "far", 5),
    animal("pig", "pig"), animal("cow", "calf"),
    animal("cow", "one"), animal("cow", "two", 4), animal("cow", "three"),
    animal("cow", "four")]);
  let looks = 0;
  npc.bot.lookAt = async () => { looks++; };
  answer = () => (/calf/.test(did.at(-1)) ? "No items were found"
    : "Removed 1 item(s) from player Qwen");
  assert.equal(await npc.milkCows(), 3);
  assert.deepEqual(did, ["walk 2.5 -0.5", "hold bucket", "use calf",
    "use one", "use two", "use three", "hold air"]);
  assert.equal(looks, 4, "each animal once");
  assert.deepEqual(stock, { bucket: 6, milk_bucket: 3 });
});

test("only milk that is in the storehouse counts", async () => {
  const enough = town({ bucket: 1 }, [animal("cow", "one")]);
  let views = 0;
  enough.npc.bot.lookAt = async () => { views++; };
  answer = () => "Removed 1 item(s) from player Qwen";
  const { inventory } = getContext(enough.npc), entries = [];
  const { deposit } = inventory;
  inventory.deposit = async (...entry) => {
    entries.push(entry[0]);
    return deposit(...entry);
  };
  assert.equal(await enough.npc.milkCows(), 1);
  assert.deepEqual(entries, ["minecraft:milk_bucket"]);
  assert.equal(views, 1, "no waiting for more");
  assert.deepEqual(enough.stock, { bucket: 0, milk_bucket: 1 });
  const calves = town({ bucket: 1 }, [animal("cow", "calf")]);
  const stored = calves.npc.milkCows();
  assert.equal(await stored, 0);
  assert.deepEqual(calves.stock, { bucket: 1 }, "no entry for no milk");
  const full = town({ bucket: 2 }, [animal("cow", "one")]);
  answer = () => "Removed 1 item(s) from player Qwen";
  const { deposit: put } = getContext(full.npc).inventory;
  getContext(full.npc).inventory.deposit = async (item, count) =>
    (item === "minecraft:bucket" ? put(item, count) : 0);
  assert.equal(await full.npc.milkCows(), 0, "no room");
  assert.deepEqual(full.stock, { bucket: 1 });
  const none = town({}, [animal("cow", "one")]);
  assert.equal(await none.npc.milkCows(), 0);
  assert.deepEqual(none.did, []);
});

test("chores stop at the wanted number and when cancelled", async () => {
  const cows = ["a", "b", "c"].map((uuid) => animal("cow", uuid));
  const { npc, did } = town({}, cows);
  const tend = async ({ uuid }) => { did.push(uuid); return true; };
  assert.equal(await npc.tendByHand("cow", "bucket", 2, tend), 2);
  assert.deepEqual(did.slice(-3), ["a", "b", "hold air"]);
  did.length = 0;
  npc.cancel = true;
  assert.equal(await npc.tendByHand("cow", "bucket", 2, tend), 0);
  assert.deepEqual(did, ["walk 2.5 -0.5"], "cancelled on the way");
  npc.cancel = false;
  assert.equal(await npc.tendByHand("cow", "bucket", 2, async () => {
    npc.cancel = true;
    return true;
  }), 1, "cancelled between two cows");
  const waiting = town({});
  let looks = 0;
  waiting.npc.bot.lookAt = async () => { looks++; };
  await waiting.npc.tendByHand("cow", "bucket", 2, tend);
  assert.equal(looks, 3, "none after the last look");
  waiting.npc.bot.lookAt = async () => { looks++; waiting.npc.cancel = true; };
  await waiting.npc.tendByHand("cow", "bucket", 2, tend);
  assert.equal(looks, 4);
});

// In a full bag, milk and fish are lost.
test("a bag that is nearly full is emptied before a chore", async () => {
  const { npc, stock } = town({ bucket: 1 });
  const { inventory } = npc.bot, { deposit } = getContext(npc).inventory;
  inventory.items = () => [{ name: "egg", count: 16, components: [] },
    { name: "bow", count: 1 }, { name: "egg", count: 4 }, { name: "bow",
      count: 1, components: [{ type: "enchantments" }] },
    { name: "sand", count: 9 }, { name: "rail", count: 2 }];
  getContext(npc).inventory.deposit = async (item, count) =>
    (item.endsWith("sand") ? 5 : item.endsWith("rail") ? 0
      : deposit(item, count));
  await npc.emptyBag();
  assert.deepEqual(sent, [], "nine slots are enough");
  inventory.emptySlotCount = () => 8;
  await npc.emptyBag();
  assert.deepEqual(sent, ["clear Qwen minecraft:egg 20",
    "clear Qwen minecraft:sand 5"]);
  assert.equal(stock.egg, 20);
  let times = 0;
  npc.emptyBag = async () => { times++; };
  for (const chore of ["milkCows", "shearSheep"]) await npc[chore]();
  await npc.fishByHand(0);
  assert.equal(times, 3);
});

test("cows far from the gate are lured with wheat", async () => {
  const cow = animal("cow", "far", 7), { npc, did } = town({}, [cow]);
  npc.hold = async (item) => {
    did.push(item);
    if (item === "wheat") cow.position = new Vec3(2, 69, 0);
  };
  await npc.tendByHand("cow", "bucket", 1, async () => did.push("milk"));
  assert.deepEqual(did.slice(1), ["bucket", "wheat", "bucket", "milk", "air"]);
});

test("an NPC stands outside the gate of the animal's pen", async () => {
  const { npc, did } = town();
  const tend = async () => true;
  assert.equal(await npc.tendByHand("fox", "bucket", 2, tend), 0);
  for (const [type, walk] of [["sheep", "walk 7.5 8.5"],
    ["pig", "walk -0.5 10.5"], ["goat", "walk 6.5 10.5"]]) {
    did.length = 0;
    await npc.tendByHand(type, "wheat", 1, tend);
    assert.equal(did[0], walk);
  }
});

test("woolly sheep are shorn and what falls is gathered", async () => {
  const { npc, stock, did } = town({}, [animal("sheep", "bare"),
    animal("sheep", "lamb"), animal("sheep", "woolly")]);
  answer = (command) => {
    if (/ run data get entity @s Item$/.test(command)) {
      return ['{count: 3, id: "minecraft:white_wool"}',
        '{count: 1, id: "minecraft:egg"}', '{id: "minecraft:red_wool"}',
        '{count: 1, id: "minecraft:white_wool"}', '{count: 2, id: '
        + '"minecraft:black_wool"}'].map((item) =>
        `Item has the following entity data: ${item}`).join("");
    }
    const [, uuid, shorn] = command.match(/as (\w+) if .*Sheared:(\d)b/) ?? [];
    const isShorn = uuid === "bare" || (uuid === "woolly"
      && did.includes("use woolly"));
    return Number(shorn) === Number(isShorn) ? "Test passed" : "Test failed";
  };
  let shorn;
  const { tendByHand } = npc;
  npc.tendByHand = async (...args) => {
    shorn = await tendByHand.apply(npc, args);
    return shorn;
  };
  assert.equal(await npc.shearSheep(), 6);
  assert.equal(shorn, 1, "not the lamb");
  assert.deepEqual(did.filter((what) => /^use/.test(what)),
    ["use lamb", "use woolly"]);
  assert.deepEqual(stock, { white_wool: 4, black_wool: 2 });
  assert.equal(sent.filter((command) => /kill @s$/.test(command)).length, 2);
  const none = town();
  assert.equal(await none.npc.shearSheep(), 0);
  assert.deepEqual(sent, []);
});

test("six sheep at most, and wool in the NPC's bag counts", async () => {
  const { npc, stock, did } = town({}, ["a", "b", "c", "d", "e", "f", "g"]
    .map((uuid) => animal("sheep", uuid)));
  const bag = [{ name: "red_wool", count: 1 }, { name: "map", count: 1 }];
  npc.bot.inventory.items = () => bag;
  npc.bot.useOn = ({ uuid }) => {
    did.push(uuid);
    if (uuid === "a") bag.push({ name: "red_wool", count: 2 },
      { name: "egg", count: 1 });
  };
  answer = (command) => {
    const [, uuid, shorn] = command.match(/as (\w+) if .*Sheared:(\d)b/) ?? [];
    return uuid && Number(shorn) === Number(did.includes(uuid))
      ? "Test passed" : "Test failed";
  };
  assert.equal(await npc.shearSheep(), 2);
  assert.equal(did.filter((what) => what.length === 1).length, 6);
  assert.deepEqual(stock, { red_wool: 2 });
  assert.deepEqual(sent.filter((command) => /^clear/.test(command)),
    ["clear Qwen minecraft:red_wool 2"]);
});

test("fish are caught with the rod and stored, enchanted finds not, and "
  + "the time is noted",
  async () => {
    const { npc, stock, did, work } = town();
    const bag = [{ name: "cod", count: 1 }, { name: "map", count: 1 }];
    npc.bot.inventory.items = () => bag;
    npc.bot.fish = async () => {
      bag.push({ name: "cod", count: 1 }, { name: "cod", count: 1 },
        { name: "tropical_fish", count: 1 },
        { name: "enchanted_book", count: 1 });
      npc.cancel = true;
    };
    const text = "Caught 2 cod, 1 tropical fish. It's all in the storehouse.";
    const before = Date.now();
    assert.equal(await npc.goFishing(9), text);
    assert.ok(getContext().state.fishedAt >= before);
    assert.deepEqual(work, [{ by: "Qwen", type: "fish", label: text,
      status: "done", x: 0, z: 0 }]);
    assert.deepEqual(stock, { cod: 2, tropical_fish: 1 });
    assert.deepEqual(sent, ["clear Qwen minecraft:cod 2",
      "clear Qwen minecraft:tropical_fish 1",
      "clear Qwen minecraft:enchanted_book 1"]);
    assert.deepEqual(did, ["walk 0.5 0.5",
      "hold fishing_rod[enchantments={lure:3}]", "hold air"]);
    npc.cancel = false;
    npc.bot.fish = async () => { npc.cancel = true; };
    assert.equal(await npc.goFishing(), "Nothing was biting today.");
  });

test("an NPC that cannot reach the jetty does not fish", async () => {
  const { npc, did } = town();
  npc.bot.entity.position = new Vec3(9, 69, 0);
  npc.reachSmart = async () => false;
  assert.deepEqual(await npc.fishByHand(1), {});
  npc.bot.fish = async () => { npc.cancel = true; };
  assert.deepEqual(did, ["walk 0.5 0.5"]);
  npc.reachSmart = async () => true;
  await npc.fishByHand(1);
  assert.equal(did.at(-1), "hold air");
  did.length = 0;
  await npc.fishByHand(1);   // cancelled on the way
  assert.deepEqual(did, ["walk 0.5 0.5"]);
});

test("a fish task logs one entry for its trip", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const { npc, work } = town(), { team } = getContext(npc);
  Object.assign(team, { snapshot: { players: {} },
    updateWork: (_, end) => work.push(end) });
  npc.cast = async () => t.mock.timers.tick(60000);
  await npc.runTask({ type: "fish" });
  assert.deepEqual(work.map((one) => one.type ?? one),
    ["fish", { status: "done", result: "Nothing was biting today." }]);
});

test("fishing takes one to four minutes, and leaves no rod", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const { npc, did } = town();
  let casts = 0;
  npc.cast = async () => { casts++; t.mock.timers.tick(30000); };
  for (const [minutes, wanted] of [[undefined, 2], [0, 2], [-3, 2], [3, 6],
    [9, 8], ["soon", 2]]) {
    casts = 0;
    await npc.goFishing(minutes);
    assert.equal(casts, wanted, `${minutes} minutes`);
  }
  npc.cast = async () => { throw new Error("no connection"); };
  await assert.rejects(npc.fishByHand(1), /no connection/);
  assert.equal(did.at(-1), "hold air");
});

test("fish that find no room are not counted", async () => {
  const { npc } = town();
  npc.bot.inventory.items = () => (npc.cancel
    ? [{ name: "cod", count: 1 }] : []);
  npc.cast = async () => { npc.cancel = true; };
  getContext(npc).inventory.deposit = async () => 0;
  assert.deepEqual(await npc.fishByHand(1), {});
});

test("a line without a bite is reeled in", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { npc, did } = town();
  npc.bot.fish = () => new Promise(() => {});
  const cast = npc.cast();
  t.mock.timers.tick(40000);
  assert.equal(await cast, false);
  assert.deepEqual(did, ["reel in"]);
  npc.bot.fish = async () => {};
  assert.equal(await npc.cast(), true);
  npc.bot.fish = async () => { throw new Error("the line broke"); };
  assert.equal(await npc.cast(), false);
  assert.equal(did.length, 1, "no line is out");
});

test("a player who asks for wool or milk gets it by hand", async () => {
  const { npc } = town();
  const said = [];
  npc.say = async (text) => said.push(text);
  npc.shearSheep = async () => 4;
  let milkings = 0;
  npc.milkCows = async () => { milkings++; return 0; };
  assert.equal(await npc.collectProduce("wool"), "4 wool");
  assert.equal(await npc.collectProduce("milk"), "0 milk");
  assert.match(said[0], /4 wool is in the storehouse/);
  assert.match(said[1], /^No milk today/);
  assert.equal(milkings, 1);
  npc.milkCows = async () => 2;
  assert.equal(await npc.collectProduce("milk"), "2 milk");
  assert.match(said[2], /2 buckets of milk/);
});
