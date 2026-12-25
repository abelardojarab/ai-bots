// Holiday decorations: the mayor puts them up when a holiday begins and
// takes them down when it is over. The dates are in behaviors.holidays.
// Each block set is noted in state.holiday, and only those are taken
// away: what a player put there, or changed since, stays.
const { log, rcon } = require("./core");
const { POST_PIECE } = require("./lampposts");

const DAY_MS = 24 * 3600000;
const WOOL = { r: "red_wool", w: "white_wool", b: "blue_wool",
  p: "pink_wool", y: "yellow_wool", l: "light_blue_wool", o: "orange_wool",
  k: "black_wool", g: "green_wool" };
// art: the centrepiece seen from the south, one letter a block (WOOL);
// without it, a tree. small: what goes beside the lamp posts.
const THEMES = {
  christmas: { small: ["potted_spruce_sapling", "red_wool", "green_wool",
    "white_candle[candles=3,lit=true]"] },
  halloween: { small: ["jack_o_lantern", "pumpkin", "jack_o_lantern"],
    art: ["..g..", "ooooo", "okoko", "ooooo", "okkko", ".ooo."] },
  valentine: { small: ["potted_poppy", "potted_pink_tulip",
    "red_candle[candles=4,lit=true]"],
  art: [".r.r.", "rprrr", "rrrrr", ".rrr.", "..r.."] },
  easter: { small: ["potted_pink_tulip", "potted_dandelion",
    "potted_white_tulip", "yellow_candle[candles=4,lit=true]"],
  art: [".ppp.", "ppppp", "ylyly", "lylyl", "ppppp", ".ppp."] },
  independence: { small: ["red_candle[candles=4,lit=true]",
    "white_candle[candles=4,lit=true]", "blue_candle[candles=4,lit=true]"],
  art: ["bbrrr", "bbwww", "rrrrr", "wwwww", "rrrrr"] },
};
// leaves around the trunk by height: how far out, and whether to the
// corners
const TREE = [null, [2, true], [2, false], [1, true], [2, false], [1, true],
  [1, false], [0, true]];
const BAUBLES = ["red_wool", "shroomlight", "yellow_wool"];
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const VERGE = /^(grass_block|dirt|moss_block|podzol)$/;
// under a centrepiece: not water, a plant, a slab or a workstation
const FLOOR = new RegExp("^(grass_block|dirt|moss_block|podzol|stone"
  + "|smooth_stone|.*_planks|.*bricks|.*concrete|.*terracotta"
  + "|(polished_)?(andesite|diorite|granite))$");
const LAMPS = ["redstone_lamp", "lantern", "soul_lantern"];
const REACH = 3;       // free ground around a centrepiece's middle
const HEIGHT = 9;      // and free air over it
const SEARCH = 40;     // how far from the stop one may stand
const SIGHT = 48;      // lamp posts this near a stop get something
const NEAR = 24;       // walk to blocks further than this

// Returns the "MM-DD" of a date given as that, or as easter, easter-7...;
// null if it is neither.
function monthDay(when, year) {
  const offset = String(when).match(/^easter([+-]\d+)?$/);
  if (!offset) {
    return /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(when) ? when
      : null;
  }
  // the Meeus/Jones/Butcher computus
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const g = Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3);
  const h = (19 * a + b - Math.floor(b / 4) - g + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - c % 4) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const sum = h + l - 7 * m + 114;
  const easter = Date.UTC(year, Math.floor(sum / 31) - 1, sum % 31 + 1);
  return new Date(easter + (+offset[1] || 0) * DAY_MS)
    .toISOString().slice(5, 10);
}

// Returns the blocks of a theme's centrepiece, [dx, dy, dz, block], from
// the ground up.
function centrepiece({ art }) {
  if (art) {
    return [...art].reverse().flatMap((row, dy) => [...row].flatMap(
      (letter, x) => (letter === "." ? [] : [[x - 2, dy, 0, WOOL[letter]]])));
  }
  const blocks = [];
  TREE.forEach((ring, dy) => {
    if (dy < TREE.length - 1) blocks.push([0, dy, 0, "spruce_log"]);
    if (!ring) return;
    const [far, corners] = ring;
    for (let dx = -far; dx <= far; dx++) {
      for (let dz = -far; dz <= far; dz++) {
        const out = Math.abs(dx) + Math.abs(dz);
        if ((!out && far) || (!corners && out === 2 * far)) continue;
        const rim = far && Math.max(Math.abs(dx), Math.abs(dz)) === far;
        const turn = (dx * 3 + dz * 5 + dy * 7 + 90) % 9;
        blocks.push([dx, dy, dz, (rim && BAUBLES[turn])
          || "spruce_leaves[persistent=true]"]);
      }
    }
  });
  return [...blocks, [0, TREE.length, 0, "shroomlight"]];
}

class Holidays {
  // context: behaviors, state, saveState, team (blockAt), works (pathSet),
  // blocksDoorway, places
  constructor(context) { this.context = context; }

  // Returns the entry of behaviors.holidays.list for the day, or null. One
  // with an unknown theme or a mistyped date is never the day's.
  today(date = new Date()) {
    const { list = [], timeZone } = this.context.behaviors.holidays ?? {};
    const day = date.toLocaleDateString("en-CA", { timeZone });
    const year = +day.slice(0, 4), now = day.slice(5);
    return list.find(({ theme, from, to }) => {
      const [first, last] = [monthDay(from, year), monthDay(to, year)];
      if (!THEMES[theme] || !first || !last) return false;
      return first <= last ? first <= now && now <= last
        : now >= first || now <= last;
    }) ?? null;
  }

  // Returns whether there is something to put up or to take down.
  due(date) {
    const { holiday } = this.context.state;
    const today = this.today(date);
    return holiday ? holiday.name !== today?.name || !holiday.done : !!today;
  }

  // Runs one round of npc, the mayor. What it leaves undone when stopped, and
  // blocks out of reach, are for the next one. Returns what it did, for the
  // log.
  async round(npc, date) {
    const { state } = this.context;
    const today = this.today(date);
    const old = state.holiday;
    if (old && old.name !== today?.name) {
      await npc.say(`${old.name} is over: I'm taking the decorations down.`);
      await this.takeDown(npc);
      if (state.holiday) return `${state.holiday.placed.length} blocks of `
        + `${old.name} are still up`;
      if (!today || npc.cancel) return `took down ${old.name}`;
    }
    if (!today) return "no holiday now";
    if (!state.holiday) {
      state.holiday = { name: today.name, placed: [], done: false };
      await npc.say(`It's ${today.name}! I'm decorating the town.`);
    }
    await this.putUp(npc, today);
    return `${state.holiday.placed.length} blocks for ${today.name}`;
  }

  // Removes what was put up, and forgets it once nothing is left.
  async takeDown(npc) {
    const { state, saveState } = this.context;
    const { placed } = state.holiday;
    const left = [];
    // the last first, so that nothing falls
    while (placed.length && !npc.cancel) {
      const [x, y, z, block] = placed.at(-1);
      await this.near(npc, x, y, z);
      // a candle may be out by now: the kind of block counts, not its state
      const here = `block ${x} ${y} ${z} minecraft:${block.split("[")[0]}`;
      await rcon(`execute if ${here} run setblock ${x} ${y} ${z} air`);
      const gone = await rcon(`execute unless ${here}`);
      placed.pop();
      if (!/passed/i.test(gone ?? "")) left.unshift([x, y, z, block]);
    }
    placed.push(...left);
    if (!placed.length) delete state.holiday;
    saveState();
  }

  // Puts up what is not there yet, at each stop.
  async putUp(npc, { name, theme }) {
    const { behaviors, state, saveState, places, blocksDoorway,
      team, works } = this.context;
    const holiday = state.holiday, stops = behaviors.holidays.stops ?? [];
    const all = places.all();
    let missing = 0;
    const at = (x, y, z) => team.blockAt(x, y, z)?.name;
    const paths = works.pathSet();
    const free = (x, y, z) => at(x, y, z) === "air"
      && !paths.has(`${x},${z}`) && !blocksDoorway(x, y, z);
    const { small } = THEMES[theme];
    for (const [index, stop] of stops.entries()) {
      const place = all[stop];
      if (!place || npc.cancel) continue;
      await npc.goTo(place.x, place.y, place.z, 4, 60000);
      await npc.settle();
      if (npc.cancel) break;
      // the first stop has the centrepiece, once
      if (!index) {
        holiday.middle ??= this.openSpot(place, at, free);
        if (!holiday.middle) log(npc.name, `no room for ${name}'s centrepiece`);
        else missing += await this.build(npc, holiday, theme);
      }
      const lamps = npc.bot.findBlocks({ maxDistance: SIGHT, count: 200,
        matching: LAMPS.map((lamp) =>
          npc.bot.registry.blocksByName[lamp].id) });
      for (const post of lamps) {
        if (npc.cancel) break;
        let y = post.y;
        while (POST_PIECE.test(at(post.x, y - 1, post.z) ?? "")) y--;
        // a lamp on a wall or a railing is no lamp post
        if (post.y - y < 2) continue;
        const side = SIDES.map(([dx, dz]) => [post.x + dx, post.z + dz]);
        // decorated from another stop
        if (holiday.placed.some(([x, height, z]) => height === y
          && side.some(([sx, sz]) => sx === x && sz === z))) continue;
        const spot = side.find(([x, z]) => VERGE.test(at(x, y - 1, z) ?? "")
          && free(x, y, z) && at(x, y + 1, z) === "air");
        if (!spot) continue;
        if (!await this.set(npc, spot[0], y, spot[1],
          small[holiday.placed.length % small.length])) missing++;
      }
    }
    holiday.done = !npc.cancel && !missing;
    saveState();
  }

  // Goes on with the centrepiece, where it was stopped if it was. Returns
  // how many of its blocks were out of reach.
  async build(npc, holiday, theme) {
    const { x, y, z } = holiday.middle;
    const there = new Set(holiday.placed.map((each) =>
      each.slice(0, 3).join()));
    let missing = 0;
    for (const [dx, dy, dz, block] of centrepiece(THEMES[theme])) {
      if (npc.cancel) return missing;
      const cell = [x + dx, y + dy, z + dz];
      if (there.has(cell.join())) continue;
      if (!await this.set(npc, ...cell, block)) missing++;
    }
    return missing;
  }

  // Returns the open spot nearest place for a centrepiece, or null.
  openSpot(place, at, free) {
    const spots = [];
    for (let dx = -SEARCH; dx <= SEARCH; dx++) {
      for (let dz = -SEARCH; dz <= SEARCH; dz++) {
        spots.push({ x: place.x + dx, y: place.y, z: place.z + dz,
          away: Math.hypot(dx, dz) });
      }
    }
    const open = ({ x, y, z }) => {
      for (let dx = -REACH; dx <= REACH; dx++) {
        for (let dz = -REACH; dz <= REACH; dz++) {
          if (!FLOOR.test(at(x + dx, y - 1, z + dz) ?? "")) return false;
          if (!free(x + dx, y, z + dz)) return false;
          for (let up = 1; up < HEIGHT; up++) {
            if (at(x + dx, y + up, z + dz) !== "air") return false;
          }
        }
      }
      return true;
    };
    const spot = spots.sort((one, other) => one.away - other.away)
      .find(open);
    return spot ? { x: spot.x, y: spot.y, z: spot.z } : null;
  }

  // Sets a block where there is air, and notes it first: a restart in
  // between must not leave one that nobody knows of. Returns false when the
  // server did not get to it, true also when something else is there.
  async set(npc, x, y, z, block) {
    const { state, saveState } = this.context;
    await this.near(npc, x, y, z);
    state.holiday.placed.push([x, y, z, block]);
    saveState();
    npc.bot.swingArm();
    const reply = await rcon(`setblock ${x} ${y} ${z} minecraft:${block} keep`);
    if (/Changed the block/.test(reply ?? "")) return true;
    state.holiday.placed.pop();
    saveState();
    return /Could not set the block/.test(reply ?? "");
  }

  async near(npc, x, y, z) {
    const { position } = npc.bot.entity;
    if (Math.hypot(position.x - x, position.z - z) <= NEAR) return;
    await npc.goTo(x, y, z, 6, 40000);
  }
}

module.exports = { Holidays, monthDay, centrepiece, THEMES };
