// Town stewardship jobs the mayor can hand out on its own (no player approval needed):
//  - mineTrip: a real branch-mining tunnel at deepslate level, away from the city. Only the blocks actually dug count;
//    the ore is deposited in the City Storehouse. Lava/water touching
//    the tunnel is sealed with cobbled deepslate.
//    The tunnel is made safe as it goes (lib/tunnel.js), and the NPC walks
//    along.
//  - lightningRods: keeps lightning rods on the highest roof near each configured spot, so lightning goes to the rods
//    instead of turning villagers into witches (Java: a strike looks for a rod within 128 blocks, and the rod must be
//    the top block of its column).
const path = require("path");
const { Vec3 } = require("vec3");
const { log, sleep, withTimeout, rcon, readJSON, writeJSON } = require("../core");
const store = require("../storehouse");
const { tunnelFittings } = require("../tunnel");
const { planRide, rideBetween, tunnelStop, railCells } = require("../mineline");
const { getContext } = require("../context");
const { setWalkingRules } = require("./movement");
const { refuse } = require("./speech");

const D = new Proxy({}, { get: (_, p) => getContext()?.[p] });
const DATA = (f) => path.join(__dirname, "..", "..", f);
const MINING_PATH = DATA("mining.json");

// ore block -> [item, count] (no fortune)
const ORES = {
  coal_ore: ["coal", 1], iron_ore: ["raw_iron", 1], copper_ore: ["raw_copper", 3], gold_ore: ["raw_gold", 1],
  redstone_ore: ["redstone", 4], lapis_ore: ["lapis_lazuli", 6], diamond_ore: ["diamond", 1], emerald_ore: ["emerald", 1],
};
const oreDrop = (name) => ORES[String(name).replace(/^deepslate_/, "")] ?? null;
const FLUID = /^(lava|water|bubble_column)$/;
const KEEP = /^(bedrock|chest|trapped_chest|spawner|trial_spawner|vault|end_portal_frame|barrel)$/;   // never dig these
// ACTION: break: what is never broken, even when it is named: KEEP's list
// plus the containers and their contents, and every bed and shulker box
// (the coloured ones too).
const NEVER_BREAK = new RegExp(`^(?:${KEEP.source.slice(1, -1)}`
  + `|ender_chest|hopper|dispenser|dropper|furnace|blast_furnace|smoker`
  + `|lectern|(?:[a-z_]+_)?shulker_box)$`);
const isBed = (name) => /^bed$|_bed$/.test(name);
// blocks that are nothing to break (air and the like)
const EMPTY_BLOCK = new RegExp("^(air|cave_air|void_air|structure_void"
  + "|light|water|lava|fire|soul_fire)$");

// how many cells of the upper tunnel belong to the mine's station
const MINE_STATION_CELLS = 10;
// how far from the tunnel's end ore that the town is short of is mined, and
// how many blocks of it in one trip
const VEIN_REACH = 16, VEIN_MOST = 96;
const DEFAULT_MINE = { x: -260, y: -54, z: 60, dir: "west", blocksPerTrip: 32, torchEvery: 8 };
const DEFAULT_RODS = [{ x: -103, z: 30 }, { x: 31, z: 30 }, { x: -103, z: 141 }, { x: 31, z: 141 }];

// Returns how many blocks of tunnel a trip with the argument is to dig, from
// 8 to 64: by the first whole positive number in it ("mine 64 coal"), else
// the configured blocksPerTrip, or the default when that is unset.
const tripBlocks = (arg) => Math.max(8, Math.min(64,
  Number(/(?:^|\s)(0*[1-9]\d*)(?=\s|,|$)/.exec(String(arg))?.[1])
  || (D.behaviors?.mining?.blocksPerTrip ?? DEFAULT_MINE.blocksPerTrip)));
// Returns the block coordinates ACTION: break names, as [{ x, y, z }], or
// null when the request cannot be used (more than 64 blocks, or a radius
// with a span). Takes "13 69 37", "13,69,37" and a span like
// "13 69 37 to 13 71 37" (also "13 69 37-13 71 37" or
// "(13,69,37)-(13,71,37)"). "radius N", taken out before the coordinates
// are read, widens a single point by up to N blocks around it on the
// ground (capped at 2); it is refused with a span or several points.
function breakSpots(text) {
  const raw = String(text ?? "");
  const radius = Math.min(2, Math.max(0,
    Number(/radius\s+(\d+)/i.exec(raw)?.[1] ?? 0)));
  // a hyphen between digits is a span separator, not a minus sign
  let s = raw.replace(/radius\s+\d+/gi, "")
    .replace(/(\d)-(?=-?\d)/g, "$1 - ");
  const spots = [], seen = new Set();
  let points = 0;
  let overflow = false;
  const add = (x, y, z) => {
    const key = `${x},${y},${z}`;
    if (seen.has(key)) return;
    if (spots.length >= 64) { overflow = true; return; }
    seen.add(key); spots.push({ x, y, z });
  };
  const re = new RegExp("(?<![\\d.])(-?\\d+)(?:[ ]*,[ ]*|[ ]+)"
    + "(-?\\d+)(?:[ ]*,[ ]*|[ ]+)(-?\\d+)(?![\\d.])", "g");
  let m, prev = null;
  while ((m = re.exec(s))) {
    points++;
    const [x, y, z] = m.slice(1).map(Number);
    const gap = s.slice(prev?.end ?? 0, m.index);
    if (prev && /^\s*[()\s]*(?:-|\u2013|to|\.\.)[()\s]*$/i.test(gap)) {
      // a span from the last point to this one
      const w = Math.abs(x - prev.x) + 1, h = Math.abs(y - prev.y) + 1,
        d = Math.abs(z - prev.z) + 1;
      if (w * h * d > 64) return null;
      const z1 = Math.min(prev.z, z), z2 = Math.max(prev.z, z);
      for (let a = Math.min(prev.x, x); a <= Math.max(prev.x, x); a++)
        for (let b = Math.min(prev.y, y); b <= Math.max(prev.y, y); b++)
          for (let c = z1; c <= z2; c++) add(a, b, c);
      prev = null;
    } else {
      for (let a = x - radius; a <= x + radius; a++)
        for (let c = z - radius; c <= z + radius; c++) add(a, y, c);
      prev = { x, y, z, end: re.lastIndex };
    }
  }
  if (overflow) return null;
  // a radius widens one point; with a span or several points it is a slip
  if (radius > 0 && points > 1) return null;
  return spots;
}

const stewardshipMethods = {
  // Mines the ore around the NPC that gives one of the wanted items, the
  // nearest first, and fills the holes with filler. Adds it to got.
  async mineVeins(wanted, filler, got) {
    const spots = this.bot.findBlocks({ maxDistance: VEIN_REACH,
      count: VEIN_MOST,
      matching: ({ name }) => wanted.includes(oreDrop(name)?.[0]) });
    for (const spot of spots) {
      if (this.cancel) return;
      const drop = oreDrop(this.bot.blockAt(spot)?.name);
      if (!drop) continue;
      const reply = await rcon(
        `setblock ${spot.x} ${spot.y} ${spot.z} ${filler}`);
      if (/^Changed/.test(reply)) got[drop[0]] = (got[drop[0]] ?? 0) + drop[1];
    }
  },

  async mineTrip(t = {}) {
    const cfg = { ...DEFAULT_MINE, ...(D.behaviors?.mining ?? {}) };
    const st = readJSON(MINING_PATH, { length: 0, trips: 0, totals: {} });
    const [dx, dz] = { west: [-1, 0], east: [1, 0], north: [0, -1], south: [0, 1] }[cfg.dir] ?? [-1, 0];
    const bot = this.bot;
    if (!bot?.entity) return "not in the game";
    this.busy = { label: "on a mining trip" };
    const n = tripBlocks(t.arg);
    // Every other trip works the upper tunnel at y 16, where iron, copper and coal are; the deep tunnel has the diamonds
    // and redstone. (The deep tunnel alone brought back 21 raw iron and no coal or copper in 103 trips.)
    const upper = t.level ? t.level === "upper" : st.trips % 2 === 1;
    const lenKey = upper ? "upperLength" : "length";
    st[lenKey] ??= 0;
    const level = upper ? (cfg.upperY ?? 16) : cfg.y;
    const filler = upper ? "minecraft:cobblestone" : "minecraft:cobbled_deepslate";
    await this.say(`Heading out to the Wolf Ridge mine for a mining run (${n} blocks of tunnel at ${upper ? "iron and copper level" : "deepslate level"}).`);
    const at = (i) => ({ x: cfg.x + dx * i, y: level, z: cfg.z + dz * i });
    const start = at(st[lenKey]);
    // the haul goes into the storehouse
    const sh = D.findPlace?.("storehouse")?.[1] ?? { x: -54, y: 69, z: 122 };
    const home = { x: sh.x + 0.5, y: sh.y, z: sh.z + 2.5 };
    const hopHome = () =>
      rcon(`tp ${this.name} ${home.x} ${home.y} ${home.z}`);
    // the upper tunnel has the train; the deep one has no way in on foot,
    // and the first cells are the mine station's own
    const line = upper && railCells(st) > MINE_STATION_CELLS
      ? D.behaviors?.mineLine : null;
    const last = line && at(railCells(st) - 1);
    const end = line && tunnelStop(last);
    const ride = line && planRide({ stations: [...line.stations, end] },
      bot.entity.position, last);
    const rode = ride && await this.rideMineLine(ride);
    // the cart it carries when there is no ride home
    const keepCart = () => D.carts.store(line.stations[0], 1);
    if (this.cancel) {
      if (rode) await keepCart();
      await hopHome();
      return "mining trip stopped";
    }
    if (rode) await this.stepTo({ x: start.x + 0.5 - dx, y: start.y,
      z: start.z + 0.5 - dz });
    else {
      await rcon(`tp ${this.name} ${start.x + 0.5} ${start.y} `
        + `${start.z + 0.5}`);
    }
    await sleep(1500);
    await withTimeout(bot.waitForChunksToLoad(), 20000).catch(() => {});
    const got = {}, oresFound = {};
    let dug = 0, sealed = 0, skipped = 0, reached = st[lenKey];
    const blockAt = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    const from = st[lenKey];
    for (let i = from; i < from + n && !this.cancel; i++) {
      const p = at(i);
      // the tunnel cell (feet + head) and the walls, floor and ceiling around it: mine exposed ore, seal fluids
      const shell = [[0, -1, 0], [0, 2, 0], [dz, 0, dx], [dz, 1, dx], [-dz, 0, -dx], [-dz, 1, -dx], [dx, 0, dz], [dx, 1, dz]];
      let keep = null;
      for (const [ox, oy, oz] of [[0, 0, 0], [0, 1, 0], ...shell]) {
        const b = blockAt(p.x + ox, p.y + oy, p.z + oz);
        if (!b) continue;
        const inTunnel = !ox && !oz && (oy === 0 || oy === 1);
        const drop = oreDrop(b.name);
        if (drop) {
          got[drop[0]] = (got[drop[0]] ?? 0) + drop[1];
          oresFound[b.name] = (oresFound[b.name] ?? 0) + 1;
          await rcon(`setblock ${p.x + ox} ${p.y + oy} ${p.z + oz} ${inTunnel ? "minecraft:air" : filler}`);
        } else if (FLUID.test(b.name) && !inTunnel) {
          await rcon(`setblock ${p.x + ox} ${p.y + oy} ${p.z + oz} ${filler}`); sealed++;
        } else if (inTunnel && KEEP.test(b.name)) {
          keep = b; break;
        }
      }
      // a chest or spawner in the tunnel's path stays; the tunnel goes on past it. Stopping there ended every trip
      // at the same chest with nothing dug, and the next trip started in front of it again.
      if (keep) {
        log(this.name, `mine: left the ${keep.name} at ${keep.position.x} ${keep.position.y} ${keep.position.z} in place and went on past it`);
        if (upper) st.railGap ??= i;
        skipped++; reached = i + 1; continue;
      }
      // ore veins next to the tunnel (3 blocks to each side, 2 down, 3 up), like a player following a vein it can see
      for (let side = -3; side <= 3; side++) for (let oy = -2; oy <= 3; oy++) {
        if (Math.abs(side) <= 1 && oy >= -1 && oy <= 2) continue;   // the shell, done above
        const x = p.x + dz * side, y = p.y + oy, z = p.z + dx * side;
        const drop = oreDrop(blockAt(x, y, z)?.name);
        if (!drop) continue;
        got[drop[0]] = (got[drop[0]] ?? 0) + drop[1];
        await rcon(`setblock ${x} ${y} ${z} ${filler}`);
      }
      await rcon(`fill ${p.x} ${p.y} ${p.z} ${p.x} ${p.y + 1} ${p.z} minecraft:air`);
      // a fluid beside or below was sealed above, though the bot may not
      // see it yet; a block it cannot see counts as solid rock, so it is
      // not replaced by a floor or a fence
      const holds = (side, up) => {
        const block = blockAt(p.x + dz * side, p.y + up, p.z + dx * side);
        return !block || block.boundingBox === "block"
          || FLUID.test(block.name);
      };
      const wall = (side) => ({ feet: holds(side, 0), head: holds(side, 1) });
      for (const [side, up, block] of tunnelFittings(i,
        { floor: holds(0, -1), 1: wall(1), "-1": wall(-1) },
        { direction: cfg.dir, lightEvery: cfg.torchEvery, rails: upper,
          filler: filler.replace("minecraft:", "") })) {
        await rcon(`setblock ${p.x + dz * side} ${p.y + up} `
          + `${p.z + dx * side} minecraft:${block}`);
      }
      dug++; reached = i + 1;
      if (i % 4 === 0) {
        const here = { x: p.x + 0.5, y: p.y, z: p.z + 0.5 };
        const walked = await this.tryGoto(here, 1, 6000).catch(() => false);
        if (!walked) {
          await rcon(`tp ${this.name} ${here.x} ${here.y} ${here.z}`);
        }
        bot.swingArm();
        await rcon(`playsound minecraft:block.deepslate.break block @a ${p.x} ${p.y} ${p.z} 1 1`);
        await sleep(400);
      }
    }
    if (t.wanted?.length) await this.mineVeins(t.wanted, filler, got);
    st[lenKey] = reached; st.trips++;
    for (const [k, v] of Object.entries(got)) st.totals[k] = (st.totals[k] ?? 0) + v;
    st.last = { at: new Date().toISOString(), by: this.name, dug, got, sealed };
    writeJSON(MINING_PATH, st);
    // back to town
    let back = false;
    if (rode && !this.cancel) {
      await this.stepTo({ x: end.dispenser[0] + 0.5, y: level,
        z: cfg.z + 0.5 });
      back = await this.rideMineLine(
        rideBetween([...line.stations, end], end, line.stations[0]));
    }
    if (rode && !back) await keepCart();
    if (back) await this.walkRoute(home, { noPaths: true });
    else await hopHome();
    await this.settle?.();
    let stored = 0;
    for (const [item, c] of Object.entries(got)) stored += await store.deposit(item, c).catch(() => 0);
    const haul = Object.entries(got).map(([k, v]) => `${v} ${k.replace(/_/g, " ")}`).join(", ") || "no ore this time";
    if (!dug) {
      writeJSON(MINING_PATH, st);
      throw new Error(`mining run dug nothing${skipped ? ` (${skipped} kept blocks in the way)` : ""}${this.cancel ? " (stopped)" : ""}`);
    }
    const msg = `Mining run done: ${dug} blocks of tunnel (${upper ? "upper" : "deep"} tunnel is now ${st[lenKey]} long)${sealed ? `, sealed ${sealed} lava/water leaks` : ""}. Haul: ${haul}${stored ? ` - stored in the City Storehouse` : ""}.`;
    await this.say(msg);
    D.team?.addWork({ by: this.name, type: "mining", label: msg.slice(0, 160), status: "done", x: start.x, z: start.z });
    return msg;
  },

  // ACTION: break <coordinates>: clears specific blocks at exact
  // coordinates (the quartz pillars and stray stone bricks that block a
  // path). It walks to each block under the town's no-dig rules, equips the
  // right tool from what the bot carries (bot.tool.equipForBlock), breaks
  // it with mineflayer-collectblock - whose own short hop to the block can
  // dig, but never the blocks of the list below, which are added to its
  // movements' blocksCantBreak - and falls back to RCON setblock ...
  // minecraft:air (as the mine's tunnel does) so a named block is never
  // left standing without the action saying so. Bedrock, chests, barrels,
  // shulker boxes, spawners, vaults, furnaces and beds are never broken.
  // setWalkingRules(bot) puts the town's no-digging rules back afterwards,
  // since collect() leaves its own in.
  async breakTask(t = {}) {
    const spots = breakSpots(t.text ?? t.arg);
    if (spots === null) {
      return refuse(this, "break: those coordinates do not make sense - "
        + 'name them like "break 13 69 37", at most 64 blocks, and a '
        + 'radius only with one point.');
    }
    if (!spots.length) {
      return refuse(this, "break: no block coordinates in the request - "
        + 'name them, like "break 13 69 37".');
    }
    const bot = this.bot;
    if (!bot?.entity) return "not in the game";
    this.busy = { label: `breaking ${spots.length} block(s)` };
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    // collect()'s own path rules must never dig these either
    const cant = bot.collectBlock?.movements?.blocksCantBreak;
    if (cant) {
      for (const { name, id } of Object.values(bot.registry.blocksByName)) {
        if (NEVER_BREAK.test(name) || isBed(name)) cant.add(id);
      }
    }
    const fixedTool = this.cfg?.tool;
    let dug = 0;
    const kept = [], missed = [];
    try {
      for (const p of spots) {
        if (this.cancel) break;
        // walk to this block under the town's no-dig rules first, so
        // collect() only bridges the last few blocks
        const me = bot.entity.position;
        if (Math.hypot(me.x - (p.x + 0.5), me.z - (p.z + 0.5)) > 4.5
          || Math.abs(me.y - p.y) > 3) {
          await this.tryGoto({ x: p.x + 0.5, y: p.y,
            z: p.z + 0.5 }, 4, 20000).catch(() => false);
          await sleep(300);
        }
        const block = at(p.x, p.y, p.z);
        if (!block) {
          missed.push(`block ${p.x} ${p.y} ${p.z} (not loaded)`);
          continue;
        }
        if (EMPTY_BLOCK.test(block.name)) continue;
        if (NEVER_BREAK.test(block.name) || isBed(block.name)) {
          kept.push(`${block.name} at ${p.x} ${p.y} ${p.z}`);
          continue;
        }
        let done = false;
        // collect() may dig only a short hop to the block: from farther
        // away its own digging rules could tunnel across the town
        const near = Math.hypot(bot.entity.position.x - (p.x + 0.5),
          bot.entity.position.z - (p.z + 0.5)) <= 5
          && Math.abs(bot.entity.position.y - p.y) <= 4;
        if (bot.collectBlock && near) {
          try {
            // the right tool first, from what the bot carries
            if (bot.tool?.equipForBlock) {
              await withTimeout(bot.tool.equipForBlock(block,
                { requireHarvest: false }), 10000).catch(() => {});
            }
            await withTimeout(bot.collectBlock.collect(block,
              { ignoreNoPath: true }), 60000).catch((e) => {
                // a timeout or cancel must not leave the task steering
                bot.collectBlock.cancelTask();
                throw e;
              });
            const after = at(p.x, p.y, p.z);
            done = Boolean(after && after.name !== block.name);
          } catch (e) {
            log(this.name, `break: collecting ${block.name} at `
              + `${p.x} ${p.y} ${p.z} failed: ${e.message}`);
          }
          setWalkingRules(bot);   // before the next spot's walk
        }
        if (!done && !this.cancel) {
          // the RCON fallback, so the block is never left standing; the
          // server's answer says whether the block changed (an unloaded
          // chunk is not a broken block)
          const reply = await rcon(`setblock ${p.x} ${p.y} ${p.z} `
            + `minecraft:air`);
          done = /^Changed/.test(String(reply))
            || EMPTY_BLOCK.test(at(p.x, p.y, p.z)?.name ?? "");
        }
        if (done) dug++;
        else missed.push(`${block.name} ${p.x} ${p.y} ${p.z}`);
      }
    } finally {
      // collectblock leaves its own (digging) path rules in: restore the
      // town's walking rules, and the NPC's own fixed tool
      setWalkingRules(bot);
      const want = fixedTool?.replace(/^minecraft:/, "");
      const carried = bot.inventory?.items?.()
        .find((item) => item.name === want);
      if (carried) await bot.equip(carried, "hand").catch(() => {});
      else if (fixedTool) {
        await rcon(`item replace entity ${this.name} weapon.mainhand `
          + `with ${fixedTool}`).catch(() => {});
      }
      await this.settle?.();
    }
    if (this.cancel && !dug) throw new Error("break: cancelled");
    if (!dug) {
      throw new Error(`break: broke nothing`
        + (kept.length ? `; left ${kept.join("; ")}` : "")
        + (missed.length ? `; ${missed.join("; ")}` : "")
        + (!kept.length && !missed.length ? " (already empty)" : ""));
    }
    const msg = `Broke ${dug} block(s)`
      + (kept.length ? `; left ${kept.join("; ")} (never broken)` : "")
      + (missed.length ? `; could not break ${missed.join("; ")}` : "")
      + ".";
    log(this.name, `break: ${msg}`);
    return msg;
  },

  async lightningRods() {
    const spots = D.behaviors?.lightning?.rods ?? DEFAULT_RODS;
    const bot = this.bot;
    if (!bot?.entity) return "not in the game";
    this.busy = { label: "checking the lightning rods" };
    const placed = [], ok = [];
    for (const s of spots) {
      if (this.cancel) break;
      await this.hopToGround(s.x, s.z);
      await sleep(1500);
      await withTimeout(bot.waitForChunksToLoad(), 15000).catch(() => {});
      // the highest roof within 6 blocks of the spot; a rod already on top of it means the spot is covered
      let best = null;
      for (let x = s.x - 6; x <= s.x + 6; x++) for (let z = s.z - 6; z <= s.z + 6; z++) {
        for (let y = 199; y > 60; y--) {
          const b = bot.blockAt(new Vec3(x, y, z));
          if (!b) break;
          if (b.name === "air" || b.name === "cave_air" || b.name === "light") continue;
          if (!best || y > best.y) best = { x, y, z, name: b.name };
          break;
        }
      }
      if (!best) { log(this.name, `rods: chunk at ${s.x} ${s.z} not loaded`); continue; }
      if (/lightning_rod/.test(best.name)) { ok.push(`${best.x} ${best.y} ${best.z}`); continue; }
      if (/water|lava|leaves/.test(best.name)) { log(this.name, `rods: top at ${s.x} ${s.z} is ${best.name}, skipped`); continue; }
      const r = await rcon(`setblock ${best.x} ${best.y + 1} ${best.z} minecraft:waxed_lightning_rod`);
      if (r && /Changed|placed/i.test(r)) { placed.push(`${best.x} ${best.y + 1} ${best.z}`); log(this.name, `placed a lightning rod on ${best.name} at ${best.x} ${best.y + 1} ${best.z}`); }
    }
    // it may stand on a roof: put it at its front door, then let it walk in
    const home = D.state?.houses?.[this.name];
    const e = home ? D.houseEntrance(home) : null;
    if (e) await rcon(`tp ${this.name} ${e.x + 0.5} ${e.y} ${e.z + 0.5}`).catch(() => {});
    await this.settle?.();
    const msg = placed.length ? `Put up ${placed.length} new lightning rod(s) (${placed.join("; ")}) so storms can't turn villagers into witches.` : `All ${ok.length} lightning rods are in place - villagers are safe from storms.`;
    D.team?.addWork({ by: this.name, type: "lightning", label: msg.slice(0, 160), status: "done" });
    if (placed.length) await this.say(msg);
    return msg;
  },
};

function miningSummary() {
  const st = readJSON(MINING_PATH, { length: 0, trips: 0, totals: {} });
  return `mine ${st.length} blocks long, ${st.trips} trips, mined so far: ${Object.entries(st.totals).map(([k, v]) => `${v} ${k}`).join(", ") || "nothing yet"}${st.last ? `; last trip ${st.last.at} by ${st.last.by}` : ""}`;
}

module.exports = {
  stewardshipMethods, miningSummary, oreDrop, tripBlocks, breakSpots,
};
