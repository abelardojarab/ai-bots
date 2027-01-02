// breakSpots(): the coordinates ACTION: break names. breakTask(): what it
// breaks, keeps and falls back on.
const test = require("node:test");
const assert = require("node:assert/strict");
// stub lib/core so stewardship.js loads without a server
const core = require.resolve("../lib/core");
const said = [];
// the fake world's setblock, set by fakeBot(); the real one by no test
let rconHandler = async () => "";
require.cache[core] = { id: core, filename: core, loaded: true, exports: {
  log: () => {}, sleep: async () => {}, withTimeout: (p) => p,
  rcon: async (cmd) => { said.push(cmd); return rconHandler(cmd); },
  readJSON: (f, fb) => fb, writeJSON: () => {}, locate: async () => null,
  chatLLM: async () => "", webSearch: async () => "", webFetch: async () => "",
  updateJSON: async (f, fb) => fb } };
const registry = require("prismarine-registry")("1.21.4");
const { breakSpots, stewardshipMethods } = require("../lib/npc/stewardship");

test("one point, as the quartz pillar to-do named it", () => {
  assert.deepEqual(breakSpots("the quartz pillars at 13 69 37"),
    [{ x: 13, y: 69, z: 37 }]);
  assert.deepEqual(breakSpots("13,69,37 and stone bricks at 36,70,56"),
    [{ x: 13, y: 69, z: 37 }, { x: 36, y: 70, z: 56 }]);
});

test("a span gives every block between the two points", () => {
  assert.deepEqual(breakSpots("break 13 69 37 to 13 71 37"),
    [{ x: 13, y: 69, z: 37 }, { x: 13, y: 70, z: 37 },
      { x: 13, y: 71, z: 37 }]);
  assert.deepEqual(breakSpots("(13,69,37)-(13,71,37)"),
    [{ x: 13, y: 69, z: 37 }, { x: 13, y: 70, z: 37 },
      { x: 13, y: 71, z: 37 }]);
});

test("a hyphen after a digit is a span, not a minus sign", () => {
  assert.deepEqual(breakSpots("13 69 37-13 71 37"),
    [{ x: 13, y: 69, z: 37 }, { x: 13, y: 70, z: 37 },
      { x: 13, y: 71, z: 37 }]);
});

test("radius widens a single point and is capped at 2", () => {
  const spots = breakSpots("13 69 37 radius 9");
  assert.equal(spots.length, 25);   // 5x5, not 19x19
  assert.ok(spots.some((s) => s.x === 11 && s.z === 35));
  assert.deepEqual(breakSpots("radius 1 13 69 37"),
    [{ x: 12, y: 69, z: 36 }, { x: 12, y: 69, z: 37 },
      { x: 12, y: 69, z: 38 }, { x: 13, y: 69, z: 36 },
      { x: 13, y: 69, z: 37 }, { x: 13, y: 69, z: 38 },
      { x: 14, y: 69, z: 36 }, { x: 14, y: 69, z: 37 },
      { x: 14, y: 69, z: 38 }]);
});

test("more than 64 blocks is refused, not cut", () => {
  assert.equal(breakSpots("1 60 1 to 200 80 200"), null);
  assert.equal(breakSpots("1 60 1 to 8 68 8"), null);   // 8x9x8 = 576
  assert.equal(breakSpots("1 60 1 to 4 63 4")?.length, 64);
});

test("nothing in the text means nothing to break", () => {
  assert.deepEqual(breakSpots("clear the quartz pillars"), []);
  assert.deepEqual(breakSpots(""), []);
});

// A bot on a plain world of one block kind, with the pieces breakTask uses.
function fakeBot(name, opts = {}) {
  const blocks = new Map(Object.entries(opts.blocks ?? {}));
  const dug = [], calls = [];
  rconHandler = async (cmd) => {
    const m = /^setblock (-?\d+) (-?\d+) (-?\d+) minecraft:air$/.exec(cmd);
    if (m && !opts.rconFails
      && blocks.get(`${m[1]},${m[2]},${m[3]}`)?.name !== "air") {
      blocks.set(`${m[1]},${m[2]},${m[3]}`, at(+m[1], +m[2], +m[3], "air"));
      return "Changed";
    }
    return "";
  };
  const bot = {
    entity: { position: { x: 13.5, y: 69, z: 40 } },
    registry,
    blockAt: ({ x, y, z }) => blocks.get(`${x},${y},${z}`) ?? null,
    tool: { equipForBlock: async () => { calls.push("equip"); } },
    collectBlock: {
      collect: async (block) => {
        calls.push("collect");
        // as the real collect() does: digging rules, without telling us
        bot.pathfinder.movements = { canDig: true };
        if (opts.collectFails) throw new Error("no path");
        const { x, y, z } = block.position;
        dug.push(`${x},${y},${z}`);
        blocks.set(`${x},${y},${z}`, at(x, y, z, "air"));
      },
      cancelTask: () => { calls.push("cancelTask"); },
    },
    pathfinder: { movements: { canDig: false },
      setMovements: (moves) => { calls.push("rules");
        bot.pathfinder.movements = moves; } },
    emit: () => {},
  };
  const npc = {
    name: "Test", cfg: { tool: "minecraft:diamond_pickaxe" }, bot,
    cancel: false, busy: null,
    say: async (t) => { said.push(t); },
    settle: async () => { calls.push("settle"); },
    // walking there, as the real tryGoto does: the bot ends near the goal,
    // and the town's no-dig rules are the ones it walks under
    tryGoto: async (p) => {
      calls.push(`tryGoto:${bot.pathfinder.movements.canDig}`);
      bot.entity.position = { x: p.x, y: p.y, z: p.z };
      return true;
    },
    ...stewardshipMethods,
  };
  return { npc, blocks, dug, said, calls };
}
const at = (x, y, z, name) =>
  ({ name, position: { x, y, z } });

test("breakTask breaks the named block and keeps the ones never broken",
  async () => {
    const { npc, blocks, dug } = fakeBot("Test", { blocks: {
      "13,69,37": at(13, 69, 37, "quartz_pillar"),
      "14,69,37": at(14, 69, 37, "chest"),
    } });
    const msg = await npc.breakTask({ text: "13 69 37 and 14 69 37" });
    assert.deepEqual(dug, ["13,69,37"]);
    assert.ok(blocks.has("14,69,37"), "the chest stays");
    assert.match(msg, /Broke 1 block/);
    assert.match(msg, /left chest at 14 69 37/);
  });

test("a collect that fails falls back to RCON setblock air", async () => {
    const { npc, said, calls } = fakeBot("Test", { collectFails: true,
      blocks: { "13,69,37": at(13, 69, 37, "stone_bricks") } });
    said.length = 0;
    const msg = await npc.breakTask({ text: "13 69 37" });
    assert.ok(calls.includes("collect") && calls.includes("cancelTask"),
      `collect ran and was cancelled: ${calls.join(", ")}`);
    assert.ok(said.some((c) => c === "setblock 13 69 37 minecraft:air"),
      `rcon fallback: ${said.join("; ")}`);
    assert.match(msg, /Broke 1 block/);
  });

test("out of reach after the walk, RCON clears the block, collect skips",
  async () => {
    const { npc, calls } = fakeBot("Test", { collectFails: true,
      blocks: { "36,70,56": at(36, 70, 56, "stone_bricks") } });
    npc.tryGoto = async () => false;   // the walk fails, the bot stays
    const msg = await npc.breakTask({ text: "36 70 56" });
    assert.ok(!calls.includes("collect"), "collect skipped out of reach");
    assert.match(msg, /Broke 1 block/);   // by the RCON fallback
  });

test("negative Z keeps its minus sign", () => {
    assert.deepEqual(breakSpots("13 69 -37"), [{ x: 13, y: 69, z: -37 }]);
    assert.deepEqual(breakSpots("-103, 70, -5"),
      [{ x: -103, y: 70, z: -5 }]);
  });

test("a radius with a span is refused", () => {
  assert.equal(breakSpots("13 69 37 to 13 71 37 radius 1"), null);
});

test("overlapping points are counted once", () => {
  assert.deepEqual(breakSpots("13 69 37 and 13 69 37"),
    [{ x: 13, y: 69, z: 37 }]);
});

test("a light_blue shulker box, a bed and air are never broken",
  async () => {
    const { npc, blocks } = fakeBot("Test", { blocks: {
      "1,69,1": at(1, 69, 1, "light_blue_shulker_box"),
      "2,69,1": at(2, 69, 1, "red_bed"),
      "3,69,1": at(3, 69, 1, "air"),
    } });
    // a request for nothing breakable is an error, not a silent "done"
    await assert.rejects(() => npc.breakTask({ text: "1 69 1 2 69 1 3 69 1" }),
      (e) => /broke nothing/.test(e.message)
        && /light_blue_shulker_box at 1 69 1/.test(e.message)
        && /red_bed at 2 69 1/.test(e.message));
    assert.ok(blocks.has("1,69,1") && blocks.has("2,69,1"));
  });

test("a block collect and RCON both fail on is missed, not broken",
  async () => {
    const { npc } = fakeBot("Test", { collectFails: true, rconFails: true,
      blocks: { "13,69,37": at(13, 69, 37, "quartz_pillar") } });
    await assert.rejects(() => npc.breakTask({ text: "13 69 37" }),
      /broke nothing/);
  });

test("an unloaded coordinate is missed, not broken", async () => {
    const { npc } = fakeBot("Test", { blocks: {} });
    await assert.rejects(() => npc.breakTask({ text: "9 69 9" }),
      /not loaded/);
  });

test("an all-air request is an error, not a done", async () => {
    const { npc } = fakeBot("Test", { blocks: {
      "5,69,5": at(5, 69, 5, "air"),
    } });
    await assert.rejects(() => npc.breakTask({ text: "5 69 5" }),
      /already empty/);
  });

test("several points with a radius are refused", () => {
  assert.equal(breakSpots("13 69 37 and 36 70 56 radius 1"), null);
});

test("points whose total passes 64 are refused by the cap", () => {
  // two spans of 33 and one point: 67 in all, none over 64 by itself,
  // so it is the 64-spot cap that refuses them
  assert.equal(breakSpots("0 64 0 to 32 64 0 and 40 64 0 to 72 64 0 "
    + "and 80 64 0"), null);
});

test("the never-break list goes into collect()'s rules too", async () => {
    const { npc } = fakeBot("Test", { blocks: {
      "13,69,37": at(13, 69, 37, "quartz_pillar"),
    } });
    npc.bot.collectBlock.movements = { blocksCantBreak: new Set() };
    await npc.breakTask({ text: "13 69 37" });
    const cant = npc.bot.collectBlock.movements.blocksCantBreak;
    assert.ok(cant.has(registry.blocksByName.bedrock.id));
    assert.ok(cant.has(registry.blocksByName.red_bed.id));
    assert.ok(!cant.has(registry.blocksByName.quartz_pillar.id));
  });

test("a cancelled run that dug nothing is an error", async () => {
    const { npc, said } = fakeBot("Test", {
      blocks: { "13,69,37": at(13, 69, 37, "quartz_pillar") } });
    npc.cancel = true;
    said.length = 0;
    await assert.rejects(() => npc.breakTask({ text: "13 69 37" }),
      /cancelled/);
    assert.ok(!said.some((c) => c.startsWith("setblock")),
      "no RCON after the cancel");
  });

test("two numbers are not a coordinate, and a decimal is not split", () => {
  assert.deepEqual(breakSpots("break 170 37"), []);
  assert.deepEqual(breakSpots("13.5 69 37"), []);
  assert.deepEqual(breakSpots("13 69 37.5"), []);
});

test("the fixed tool is re-equipped from the inventory when carried",
  async () => {
    const { npc } = fakeBot("Test", { blocks: {
      "13,69,37": at(13, 69, 37, "quartz_pillar"),
    } });
    let equipped = null;
    npc.bot.inventory = { items: () => [{ name: "diamond_pickaxe" }] };
    npc.bot.equip = async (item, to) => { equipped = [item.name, to]; };
    await npc.breakTask({ text: "13 69 37" });
    assert.deepEqual(equipped, ["diamond_pickaxe", "hand"]);
  });

test("a bot that is not in the game says so", async () => {
    const { npc } = fakeBot("Test", { blocks: {} });
    npc.bot.entity = null;
    assert.equal(await npc.breakTask({ text: "13 69 37" }),
      "not in the game");
  });

test("no coordinates and more than 64 are refused, not done", async () => {
    const { npc } = fakeBot("Test", { blocks: {} });
    const none = await npc.breakTask({ text: "break the pillar" });
    assert.ok(none.refused, "no coordinates refuses");
    const many = await npc.breakTask({
      text: "1 60 1 to 200 80 200" });
    assert.ok(many.refused, "more than 64 refuses");
  });

test("it walks over, equips and settles when breaking one block",
  async () => {
    const { npc, calls } = fakeBot("Test", { blocks: {
      "36,69,56": at(36, 69, 56, "quartz_pillar"),
    } });
    await npc.breakTask({ text: "36 69 56" });
    assert.ok(calls.some((c) => c.startsWith("tryGoto")), "it walked there");
    assert.ok(calls.includes("equip"), "it equipped the right tool");
    assert.ok(calls.includes("settle"), "it settled afterwards");
  });

test("the no-dig rules are back before the next spot walks, and at the end",
  async () => {
    const { npc, calls } = fakeBot("Test", { blocks: {
      "13,69,37": at(13, 69, 37, "quartz_pillar"),
      "36,69,56": at(36, 69, 56, "quartz_pillar"),
    } });
    await npc.breakTask({ text: "13 69 37 and 36 69 56" });
    // collect() left digging rules after the first spot; the second
    // spot's walk must be under the town's no-dig rules again
    const second = calls.filter((c) => c.startsWith("tryGoto")).at(-1);
    assert.equal(second, "tryGoto:false",
      `walked under: ${calls.join(", ")}`);
    assert.equal(npc.bot.pathfinder.movements.canDig, false);
  });

test("a run that never collected still restores the rules at the end",
  async () => {
    const { npc, calls } = fakeBot("Test", { blocks: {
      "13,69,37": at(13, 69, 37, "quartz_pillar"),
    } });
    npc.bot.pathfinder.movements = { canDig: true };
    npc.bot.collectBlock = null;          // no collect: straight to RCON
    await npc.breakTask({ text: "13 69 37" });
    assert.ok(calls.includes("rules"), "setWalkingRules ran");
    assert.equal(npc.bot.pathfinder.movements.canDig, false);
  });

test("a block above walks up to it and collects", async () => {
    const { npc, calls } = fakeBot("Test", { blocks: {
      "13,75,40": at(13, 75, 40, "quartz_pillar"),
    } });
    const msg = await npc.breakTask({ text: "13 75 40" });
    assert.ok(calls.some((c) => c.startsWith("tryGoto")), "it walked up");
    assert.ok(calls.includes("collect"), "and collected it");
    assert.match(msg, /Broke 1 block/);
  });

test("a block already in reach is not walked to again", async () => {
    const { npc, calls } = fakeBot("Test", { blocks: {
      "13,69,37": at(13, 69, 37, "quartz_pillar"),
    } });
    await npc.breakTask({ text: "13 69 37" });
    assert.ok(!calls.some((c) => c.startsWith("tryGoto")),
      "no walk when already close");
  });

test("vertically out of reach, collect is skipped and RCON clears it",
  async () => {
    const { npc, calls } = fakeBot("Test", { collectFails: true,
      blocks: { "13,75,40": at(13, 75, 40, "quartz_pillar") } });
    npc.tryGoto = async () => false;   // horizontal 0.5, vertical 6
    const msg = await npc.breakTask({ text: "13 75 40" });
    assert.ok(!calls.includes("collect"), "collect skipped: too high");
    assert.match(msg, /Broke 1 block/);
  });

test("a cancel during collect stops before the RCON fallback",
  async () => {
    const { npc, said } = fakeBot("Test", {
      blocks: { "13,69,37": at(13, 69, 37, "quartz_pillar") } });
    npc.bot.collectBlock.collect = async () => {
      npc.cancel = true;
      throw new Error("stop");
    };
    said.length = 0;
    await assert.rejects(() => npc.breakTask({ text: "13 69 37" }),
      /cancelled/);
    assert.ok(!said.some((c) => c.startsWith("setblock")),
      "no RCON once cancelled");
  });

test("the NPC's fixed tool is back in its hand afterwards", async () => {
    const { npc } = fakeBot("Test", { blocks: {
      "13,69,37": at(13, 69, 37, "quartz_pillar"),
    } });
    said.length = 0;
    await npc.breakTask({ text: "13 69 37" });
    const want = /weapon\.mainhand with minecraft:diamond_pickaxe/;
    assert.ok(said.some((c) => want.test(c)), said.join("; "));
  });

test("nothing broken and something kept is an error, not a done", async () => {
    const { npc } = fakeBot("Test", { collectFails: true, blocks: {
      "1,1,1": at(1, 1, 1, "bedrock"),
    } });
    await assert.rejects(() => npc.breakTask({ text: "1 1 1" }),
      /broke nothing/);
  });
