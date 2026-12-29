// The mayor's land office (lib/landoffice.js), and the builds that get
// their plots there. A stub takes lib/core.js's place (it needs the live
// secrets); its chatLLM answers with the next of plans.
const test = require("node:test");
const assert = require("node:assert/strict");
const asked = [];
let plans = [];
require.cache[require.resolve("../lib/core")] = { exports: {
  log: () => {}, sleep: async () => {}, readJSON: (_, fallback) => fallback,
  chatLLM: async (_, system, request) => {
    asked.push({ system, request });
    return JSON.stringify(plans.shift());
  } } };
const { LandOffice, plotSize, spotIn, isFixed } =
  require("../lib/landoffice");
const { constructionMethods, nameOf } = require("../lib/construction");

// Returns a town of grass at y 68 with one area, x and z 0 to 29, where
// odd ("x,z" -> [height, block]) differs, and its land office.
function town(odd = {}, { claims = [], behaviors = {}, notes = [] } = {}) {
  const context = {
    state: { claims }, saveState: () => {},
    behaviors: { land: { city: [{ x1: 0, x2: 29, z1: 0, z2: 29 }],
      districts: [] },
      roles: { mayor: "Gemini" }, ...behaviors },
    playerBuilds: { data: { notes }, taste: () => "" },
    team: { blockAt: (x, y, z) => {
      const [top, name] = odd[`${x},${z}`] ?? [68, "grass_block"];
      if (name === null) return null;
      return { name: y > top ? "air" : y === top ? name : "gravel" };
    } },
  };
  context.land = new LandOffice(context);
  return context;
}
const request = { by: "Qwen", what: "a kiosk", near: { x: 0, z: 0 },
  want: 9, least: 5 };
// every column from x1 to x2 and z1 to z2 as value
const area = (x1, x2, z1, z2, value) => {
  const columns = {};
  for (let x = x1; x <= x2; x++) {
    for (let z = z1; z <= z2; z++) columns[`${x},${z}`] = value;
  }
  return columns;
};

test("the size of a plot comes from the request", () => {
  for (const [text, want, least] of [["a 7x9 stall", 9, 5],
    ["compact 3x3 tower", 3, 3], ["a 0x0 dot", 1, 1], ["a 90 x 20 hall", 41, 5],
    ["a lightning rod post", 5, 3], ["an iron golem", 5, 3],
    ["an iron golem farm", 15, 5], ["a market", 15, 5]]) {
    assert.deepEqual(plotSize(text), { want, least }, text);
  }
});

test("the spot a request names, with or without a height", () => {
  assert.deepEqual(spotIn("a farm at 60 -40 with a wall"),
    { x: 60, z: -40 });
  assert.deepEqual(spotIn("a farm at (60, 69, -40)"), { x: 60, z: -40 });
  assert.deepEqual(spotIn("a tower at 60 -40 9 high"), { x: 60, z: -40 });
  assert.deepEqual(spotIn("a tower at 60 120 9 high"), { x: 60, z: 120 });
  assert.equal(spotIn("a farm at the plaza"), null);
});

test("stairs belong at their spot, a house with stairs does not", () => {
  assert.equal(isFixed("oak stairs to connect the walkway"), true);
  assert.equal(isFixed("a house with stairs"), false);
});

test("a plot is the largest near the bot, with a free block around it",
  async () => {
    const { land, state } = town();
    const { plot, unseen } = await land.reserve(request);
    assert.deepEqual([plot.x1, plot.x2, plot.z1, plot.z2, plot.size, plot.y],
      [1, 9, 1, 9, 9, 69]);
    assert.deepEqual(unseen, []);
    assert.deepEqual(state.claims, [plot]);
    land.release(plot);
    assert.deepEqual(state.claims, []);
  });

test("a block an area names as ground counts in that area only",
  async () => {
    const concrete = [68, "light_gray_concrete"];
    const { land } = town(area(0, 69, 0, 29, concrete), { behaviors: {
      land: { districts: [], city: [
        { x1: 0, x2: 29, z1: 0, z2: 29, ground: ["light_gray_concrete"] },
        { x1: 40, x2: 69, z1: 0, z2: 29 }] } } });
    const { plot } = await land.reserve({ ...request, near: { x: 69, z: 0 } });
    assert.ok(plot.x2 <= 29);
  });

test("bots that ask at the same time get different plots", async () => {
  const { land } = town();
  const [one, two, three] = (await Promise.all([1, 2, 3].map(() =>
    land.reserve({ ...request, want: 12, least: 12 }))))
    .map(({ plot }) => plot);
  // two free blocks between them
  assert.deepEqual([one.x1, one.z1], [1, 1]);
  assert.ok(two.x1 - one.x2 > 2 || two.z1 - one.z2 > 2);
  assert.ok(three.x1 !== two.x1 || three.z1 !== two.z1);
});

test("a smaller plot is given when the wanted one is not free", async () => {
  const { land } = town(area(8, 29, 0, 29, [68, "dirt_path"]));
  assert.equal((await land.reserve(request)).plot.size, 6);
  assert.equal((await land.reserve(request)).plot.size, 6);
  // 30 long: three of 6 fit, a fourth does not
  assert.equal((await land.reserve(request)).plot.size, 6);
  assert.equal((await land.reserve(request)).plot, null);
});

test("no plot on streets, water, roofs or steps", async () => {
  for (const column of [[68, "polished_andesite"], [68, "water"],
    [75, "oak_planks"], [70, "grass_block"]]) {
    // one in every 6: no free 7x7 is left
    const odd = {};
    for (let x = 0; x < 30; x += 6) {
      for (let z = 0; z < 30; z += 6) odd[`${x},${z}`] = column;
    }
    const { land } = town(odd);
    assert.equal((await land.reserve(request)).plot, null, column[1]);
    assert.equal((await land.reserve({ ...request, least: 3 })).plot.size, 3);
  }
});

test("ground one block uneven will do; the build stands on the higher",
  async () => {
    const { land } = town({ "3,3": [69, "grass_block"] });
    const { plot } = await land.reserve(request);
    assert.deepEqual([plot.x1, plot.z1, plot.y], [1, 1, 70]);
  });

test("claims, pens, gates and players' builds are left alone", async () => {
  const box = { x1: 0, x2: 25, z1: 0, z2: 25 };
  for (const [name, extra] of Object.entries({
    claim: { claims: [box] },
    pen: { behaviors: { animalPens: { pens: [box] } } },
    build: { notes: [{ x: 13, z: 13, size: { w: 25, d: 3 } }] },
  })) {
    const { land } = town({}, extra);
    assert.equal((await land.reserve(request)).plot, null, name);
  }
  const { land } = town({}, { behaviors: {
    gates: [{ opening: [[0, 69, 4]] }] } });
  // six free blocks before the gate
  assert.equal((await land.reserve(request)).plot.x1, 7);
});

test("only plots within the radius; what no bot sees is named", async () => {
  const { land, behaviors } = town(area(20, 29, 0, 29, [68, null]));
  const near = { x: 15, z: 15 };
  assert.equal((await land.reserve({ ...request, near, radius: 2 })).plot,
    null);
  assert.deepEqual(await land.reserve({ ...request, radius: 9,
    near: { x: 99, z: 5 } }), { plot: null, unseen: [] });
  assert.deepEqual(await land.reserve({ ...request, radius: 9,
    near: { x: 5, z: 99 } }), { plot: null, unseen: [] });
  const { plot: close } = await land.reserve({ ...request, radius: 5,
    near: { x: 10, z: 20 }, want: 30 });
  assert.deepEqual([close.x1, close.z1, close.size], [6, 16, 9]);
  land.release(close);
  const { plot, unseen } = await land.reserve({ ...request, near,
    want: 20, least: 19 });
  assert.equal(plot, null);
  assert.deepEqual(unseen, behaviors.land.city);
});

test("a restart gives back the plots of designs", () => {
  const built = { x1: 0, x2: 3, z1: 0, z2: 3 };
  const { state } = town({}, { claims: [{ ...built, reserved: true },
    built] });
  assert.deepEqual(state.claims, [built]);
});

// Returns an NPC in context that notes what it builds, says and where it
// goes. A design's wide and deep are those of its blueprint.
function npc(context) {
  asked.length = 0;
  const noted = { built: [], said: [], went: [], askedLand: [] };
  return { ...constructionMethods, ...noted, name: "Qwen", cfg: {},
    ctx: context, bot: { entity: { position: { x: 0.5, z: 0.5 } },
      blockAt: () => null },
    say: async (text) => noted.said.push(text), settle: async () => {},
    walkRoute: async ({ x, z }) => noted.went.push([x, z]),
    goTo: async () => {}, beginJob: () => {},
    nightRest: () => { throw new Error("far enough"); },
    askForLand: (what) => noted.askedLand.push(what),
    planToBlueprint: ({ wide, deep = 3 }) => ({ minX: 0, maxX: wide - 1,
      minZ: 0, maxZ: deep - 1 }),
    async buildBlueprint(bp, label, player, onWater, here, plot) {
      noted.built.push({ label, onWater, plot,
        claimed: context.state.claims.includes(plot) });
    } };
}

test("the plot is reserved first and limits the design", async () => {
  const context = town(area(9, 29, 0, 29, [68, "dirt_path"]));
  const bot = npc(context);
  plans = [{ name: "Stall", wide: 7, onWater: true }];
  await bot.designBuild("a market", null);
  assert.equal(asked.length, 1);
  assert.match(asked[0].system, /x and z from 0 to 6,/);
  assert.equal(bot.built.length, 1);
  const [{ onWater, plot, claimed }] = bot.built;
  assert.deepEqual([onWater, plot.size, claimed], [false, 7, true]);
  assert.deepEqual(context.state.claims, [], "given back afterwards");
});

test("a design larger than its plot is made once more, then given up",
  async () => {
    const context = town(), bot = npc(context);
    plans = [{ name: "Hut", wide: 5, deep: 6 }, { name: "Hut", wide: 5 }];
    await bot.designBuild("a 5x5 hut", null);
    assert.equal(asked.length, 2);
    assert.match(asked[1].request, /was 5 by 6 blocks\. The plot is 5 by 5/);
    assert.equal(bot.built.length, 1);
    plans = [{ wide: 6 }, { wide: 5, deep: 6 }];
    await assert.rejects(bot.designBuild("a 5x5 hut", null),
      /larger than its plot/);
    assert.equal(bot.built.length, 1);
    assert.deepEqual(context.state.claims, []);
  });

test("without a plot nothing is designed, and the failure says why",
  async () => {
    const context = town(area(0, 29, 0, 29, [68, "stone_bricks"]));
    const bot = npc(context);
    await assert.rejects(bot.designBuild("a market", null),
      { message: "no free site for a market" });
    assert.equal(asked.length, 0);
    assert.match(bot.said.at(-1), /Gemini's land office has no free plot/);
  });

test("stairs with a spot are built there or not at all", async () => {
  const built = npc(town(area(0, 14, 0, 29, [68, "stone_bricks"])));
  plans = [{ name: "Shop", wide: 5 }];
  await built.designBuild("a 5x5 shop at 1 15", null);
  // the plot is the free ground beside the spot it names, not the bot's corner
  assert.equal(built.built.length, 1);
  assert.equal(built.built[0].plot.x1, 16);
  plans = [{ name: "Stairs", wide: 5 }];
  await built.designBuild("5x5 oak stairs", null);
  assert.deepEqual(built.built.map(({ plot }) => plot.x1), [16, 16]);
  // no free plot anywhere near the spot: it is refused, not built elsewhere
  const nowhere = npc(town(area(0, 29, 0, 29, [68, "stone_bricks"])));
  await assert.rejects(nowhere.designBuild("oak stairs at 1 15", null),
    /no free plot within 12 blocks of 1 15/);
  await assert.rejects(nowhere.designBuild("oak stairs at 1 15", "p1", true),
    /no free plot within 12 blocks of 1 15/);
});

test("a build goes up at the spot its request names, not near the bot",
  async () => {
    // free ground only at x 15..29: near the bot there is no plot at all
    const context = town(area(0, 14, 0, 29, [68, "stone_bricks"]));
    const bot = npc(context);
    plans = [{ name: "Shop", wide: 5 }];
    await bot.designBuild("a 5x5 shop at 25 25", null);
    assert.equal(bot.built.length, 1);
    assert.ok(bot.built[0].plot.x1 >= 20, "the plot is near the named spot");
  });

test("a spot with no free plot near it is refused, not built elsewhere",
  async () => {
    const context = town(area(0, 29, 0, 29, [68, "stone_bricks"]));
    const bot = npc(context);
    plans = [{ name: "Shop", wide: 5 }];
    await assert.rejects(bot.designBuild("a 5x5 shop at 20 20", null),
      { message: "no free plot within 48 blocks of 20 20 "
        + "for a 5x5 shop at 20 20" });
    assert.equal(asked.length, 0, "nothing was designed");
    assert.ok(bot.said.length > 0);
    assert.match(bot.said.at(-1),
      /land office has no free plot within 48 blocks of 20 20/);
    assert.deepEqual(bot.askedLand, [], "more land is not asked for");
  });

const PLACES = { all: () => ({ "timber bay": { x: 23, y: 69, z: 23 },
  "old mill": { x: 2, y: 69, z: 2, aliases: ["the hill fort"] },
  "bad hut": { x: "far", z: 5 }, "--": { x: 5, y: 69, z: 5 } }) };

test("a request that names a known place is built near it, not the bot",
  async () => {
    // the whole town is free, so only the place moves the plot from 1 1
    for (const want of ["a shop at the Timber Bay",
      "a shop at the Timber Bay, facing north",
      "a shop by Qwen at the Timber Bay with oak trim"]) {
      const context = town();
      context.places = PLACES;
      const bot = npc(context);
      plans = [{ name: "Shop", wide: 5 }];
      await bot.designBuild(want.replace("a shop", "a 5x5 shop"), null);
      assert.equal(bot.built.length, 1, want);
      assert.ok(bot.built[0].plot.x1 >= 15, `${want}: near the place`);
    }
  });

test("coordinates after the words, with no \"at\", name the spot too",
  async () => {
    const bot = npc(town());
    plans = [{ name: "Shop", wide: 5 }];
    await bot.designBuild("a 5x5 shop 25 25", null);
    assert.equal(bot.built.length, 1);
    assert.ok(bot.built[0].plot.x1 >= 15, "the plot is near 25 25");
  });

test("a place is named exactly, by its alias too, never fuzzily", async () => {
    // free ground only from x 60: 58 blocks from the "old mill" at 2 2
    const context = town(area(0, 59, 0, 29, [68, "water"]));
    context.behaviors.land.city = [{ x1: 0, x2: 99, z1: 0, z2: 29 }];
    context.places = PLACES;
    const bot = npc(context);
    plans = [{ name: "Shop", wide: 5 }];
    for (const at of ["by the old mill", "near the hill fort",
      "by Qwen at the old mill", "at the old mill near the gate",
      "next to the hill fort"]) {
      await assert.rejects(bot.designBuild(`a shop ${at}`, null),
        /no free plot within 48 blocks of 2 2/, at);
    }
    // a word shared with a place's name (timber), a place with no usable
    // coordinates and a phrase with no words name no spot
    for (const want of ["a timber shop", "a shop at the bad hut",
      "a shop at ---"]) {
      plans = [{ name: "Shop", wide: 5 }];
      await bot.designBuild(want, null);
    }
    assert.equal(bot.built.length, 3);
    assert.ok(bot.built.every(({ plot }) => plot.x1 >= 60));
  });

test("a spot-named build gets a plot up to 48 blocks off, stairs 12",
  async () => {
    // water to x 39, free ground from 40: 30 blocks from the spot at 10 10
    const context = town(area(0, 39, 0, 29, [68, "water"]));
    context.behaviors.land.city = [{ x1: 0, x2: 99, z1: 0, z2: 29 }];
    const bot = npc(context);
    plans = [{ name: "Shop", wide: 5 }];
    await bot.designBuild("a 5x5 shop at 10 10", null);
    assert.equal(bot.built.length, 1);
    assert.ok(bot.built[0].plot.x1 >= 40, "a plot at the free ground");
    plans = [{ name: "Stairs", wide: 5 }];
    // asked "here" too, a spot is never given up for the nearest free plot
    for (const here of [false, true]) {
      await assert.rejects(bot.designBuild("5x5 oak stairs at 10 10", "p1",
        here), /no free plot within 12 blocks of 10 10/);
    }
    assert.equal(bot.built.length, 1, "the stairs were not built");
  });

test("a request that names no place keeps today's behaviour", async () => {
    const context = town();
    context.places = { all: () => ({ market: { x: 25, y: 69, z: 25 } }) };
    const bot = npc(context);
    plans = [{ name: "Stall", wide: 15 }];
    await bot.designBuild("a market", null);
    assert.equal(bot.built.length, 1);
    assert.deepEqual([bot.built[0].plot.x1, bot.built[0].plot.z1], [1, 1]);
  });

test("a design goes on the map under the requested name, not the model's",
  async () => {
    const bot = npc(town());
    plans = [{ name: "Desert Farm Junction", wide: 5 }];
    await bot.designBuild("the Timber Bay Pier at -45 202", null);
    assert.deepEqual(bot.built.map(({ label }) => label), ["Timber Bay Pier"]);
    plans = [{ name: "London Civic Hall", wide: 5 }];
    await bot.designBuild("London Civic Hall", null);
    assert.deepEqual(bot.built.map(({ label }) => label),
      ["Timber Bay Pier", "London Civic Hall"]);
    plans = [{ name: "anything at all", wide: 5 }];
    await bot.designBuild("a compact brick shop at 9 9", null);
    assert.deepEqual(bot.built.map(({ label }) => label), ["Timber Bay Pier",
      "London Civic Hall", "compact brick shop"]);
    // what names the build, whatever says where (3D or bare coordinates,
    // "near", a known place) or wraps it (a leading verb, a closing full
    // stop, parentheses, a comma), cut to four words and, for a machine,
    // ending in its name
    bot.ctx.places = { all: () => ({ "old mill": { x: 2, y: 69, z: 2 } }) };
    const wants = ["a tall tower near 60 70 -40", "a pier -45 202",
      "a shop by the old mill", "the cabin at (7, 8)",
      "Please build a treehouse.", "((cabin -45 202))",
      "a tall red brick cobble iron golem farm",
      "a tall red brick cobble tower", "a shop, 25 25"];
    const before = bot.built.length;
    for (const want of wants) {
      plans = [{ name: "Model Name", wide: 5 }];
      await bot.designBuild(want, null);
    }
    assert.deepEqual(bot.built.slice(before).map(({ label }) => label),
      ["tall tower", "pier", "shop", "cabin", "treehouse", "cabin",
        "tall red brick cobble iron golem farm", "tall red brick cobble",
        "shop"]);
  });

test("a request that only says where is asked what to build there",
  async () => {
    const bot = npc(town());
    plans = [{ name: "Shop", wide: 5 }];
    assert.deepEqual(await bot.designBuild("at -45 202", null),
      { refused: "What should I build at that spot? "
        + "Tell me what to build there, not only where." });
    assert.equal(asked.length, 0, "nothing was designed");
    assert.equal(bot.built.length, 0);
    // wrapped in parentheses it still names nothing
    assert.deepEqual(await bot.designBuild("((at -45 202))", null),
      { refused: "What should I build at that spot? "
        + "Tell me what to build there, not only where." });
    assert.equal(bot.built.length, 0);
  });

test("asked for here, a build may go farther when there is no room",
  async () => {
    const context = town(area(0, 25, 0, 29, [68, "stone_bricks"]));
    context.behaviors.land.city[0].x2 = 40;
    const bot = { ...npc(context), playerPos: async () => ({ x: 0, z: 9 }) };
    plans = [{ name: "Hut", wide: 5 }];
    // too far off to see at first
    const { team } = context, { blockAt } = team;
    team.blockAt = (x, y, z) => (x > 25 ? null : blockAt(x, y, z));
    bot.settle = async () => { team.blockAt = blockAt; };
    await bot.designBuild("a 5x5 hut", "p1", true);
    assert.equal(bot.said.length, 3);
    assert.match(bot.said[0], /no free spot right here/);
    assert.equal(bot.built.length, 1);
    assert.equal(bot.built[0].plot.x1, 27);
    plans = [{ name: "Hut", wide: 5 }];
    await bot.designBuild("a 5x5 hut", "p1", true);
    assert.equal(bot.said.length, 6);
    assert.match(bot.said[3], /no free spot right here/);
    assert.equal(bot.went.length, 1, "it saw all the land by then");
  });

test("asked for here, land close by is looked at before land far away",
  async () => {
    const unseen = area(0, 9, 0, 29, [68, null]);
    const context = town(unseen);
    context.behaviors.land.city[0].x2 = 60;
    const bot = { ...npc(context), playerPos: async () => ({ x: -20, z: 9 }) };
    bot.settle = async () => Object.keys(unseen)
      .forEach((key) => delete unseen[key]);
    plans = [{ name: "Hut", wide: 3 }];
    await bot.designBuild("a 3x3 hut", "p1", true);
    assert.equal(bot.built.length, 1);
    assert.equal(bot.built[0].plot.x1, 1);
    assert.equal(bot.said.length, 2, "it did not have to look farther");
  });

test("a bot goes to an area it cannot see and looks again", async () => {
  const unseen = area(0, 29, 0, 29, [68, null]);
  const bot = npc(town(unseen));
  bot.settle = async () => Object.keys(unseen)
    .forEach((key) => delete unseen[key]);
  plans = [{ name: "Hut", wide: 5 }];
  await bot.designBuild("a 5x5 hut", null);
  assert.deepEqual(bot.went, [[15, 15]]);
  assert.equal(bot.built.length, 1);
  // one free plot in sight is enough
  Object.assign(unseen, area(20, 29, 0, 29, [68, null]));
  plans = [{ name: "Hut", wide: 5 }];
  await bot.designBuild("a 5x5 hut", null);
  assert.equal(bot.went.length, 1);
});

test("a ship needs no land", async () => {
  const bot = npc(town());
  plans = [{ name: "Raft", wide: 30, onWater: true }];
  await bot.designBuild("a raft", null);
  assert.deepEqual(bot.built, [{ label: "raft", onWater: true, plot: null,
    claimed: false }]);
});

test("a house with no room near its builder gets a plot", async (t) => {
  t.mock.method(require("node:fs"), "readFileSync", () =>
    "fill ~0 ~0 ~0 ~4 ~0 ~2 minecraft:stone");
  const context = town(), bot = npc(context);
  Object.assign(bot, { findSite: () => null });
  await assert.rejects(bot.build("tea_house", {}), /far enough/);
  assert.equal(context.state.claims.length, 1);
  const [{ style, site, x1, x2 }] = context.state.claims;
  assert.deepEqual([style, x1, x2, site.y], ["tea_house", 1, 5, 69]);
  bot.goSee = async () => { throw new Error("offline"); };
  await assert.rejects(bot.build("tea_house", {}), /offline/);
  assert.equal(context.state.claims.length, 1, "its plot is given back");
  delete context.land;
  await assert.rejects(bot.build("tea_house", {}),
    { message: "no free site for tea_house" });
});

test("the claim of a build takes the place of its plot", async () => {
  const context = town(), bot = npc(context);
  const { plot } = await context.land.reserve(request);
  await assert.rejects(constructionMethods.buildBlueprint.call(bot,
    { name: "design", list: [{ x: 0, y: 0, z: 0, block: "stone" }],
      minX: 0, maxX: 2, minZ: 0, maxZ: 2,
      minY: 0 }, "Kiosk", null, false, false, plot), /far enough/);
  assert.equal(context.state.claims.length, 1);
  const [{ style, x1, x2, z1, site }] = context.state.claims;
  assert.deepEqual([style, x1, x2, z1, site.y], ["Kiosk", 4, 6, 4, 68]);
});

test("the site is the middle of the plot", async () => {
  const bot = { ...npc(town()), walkRoute: async () => {
    throw new Error("no way"); } };
  assert.deepEqual(await bot.siteOn({ x1: 10, z1: 20, y: 69, size: 9 },
    { minX: -1, maxX: 3, minZ: 0, maxZ: 8 }), { x: 13, y: 69, z: 20 });
});

test("nameOf cuts what says where and keeps only the name", () => {
  const ctx = { places: { all: () => ({ "old mill": { x: 2, z: 2 },
    port: { x: 5, z: 5 } }) } };
  const cases = [["a shop, at 7 8", "shop"], ["by the old mill!", ""],
    ["a hut by the old mill!", "hut"], ["(build at 7 8)", ""],
    ["a pier next  to the port", "pier"], ["\u0130skele 7 8", "\u0130skele"],
    ["pier2 10 20", "pier2"], ["cat-at 10 20", "cat-at"],
    ["dock 1 2 3 4", "dock 1 2 3"],
    ["a shop by the river", "shop by the river"],
    ["42", ""]];
  for (const [text, want] of cases) assert.equal(nameOf(text, ctx), want);
});

test("a place added while the plot is awaited does not change the name",
  async () => {
    const bot = npc(town());
    plans = [{ name: "Model", wide: 5 }];
    const plotFor = bot.plotFor;
    bot.plotFor = async (...args) => {
      bot.ctx.places = { all: () => ({ "old mill": { x: 2, z: 2 } }) };
      return plotFor.apply(bot, args);
    };
    await bot.designBuild("a hut by the old mill", null);
    assert.deepEqual(bot.built.map(({ label }) => label), ["hut by the old"]);
  });
