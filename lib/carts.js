// Minecarts on the wall railway: station dispensers + cart chests (behaviors.stationCarts), finding abandoned carts,
// and the minecart chase game (IT rides after the others; a cart within 3 blocks tags you).
const { log, sleep, rcon } = require("./core");

const uuidFromInts = (ints) => ints.map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
// Returns the UUIDs in a reply of "data get entity @s UUID", in its order.
const uuidsOf = (reply) => [...String(reply ?? "")
  .matchAll(/\[I; (-?\d+), (-?\d+), (-?\d+), (-?\d+)\]/g)]
  .map((ints) => uuidFromInts(ints.slice(1, 5).map(Number)));
const COORDINATE = "(-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)d";
const POSITION = new RegExp(`\\[${COORDINATE}, ${COORDINATE}, `
  + `${COORDINATE}\\]`);
// Returns { x, y, z } from a reply of "data get entity ... Pos", or null.
const posOf = (reply) => {
  const match = reply?.match(POSITION);
  return match ? { x: +match[1], y: +match[2], z: +match[3] } : null;
};

// how near (blocks, along x plus along z) counts as at a station
const STATION_RADIUS = 6;
// a cart's speed when pushed, blocks a tick
const PUSH_SPEED = 0.9;
// how far (blocks) from the track a rider let out of a cart may be put,
// and the level of the streets: the routes also know the tunnel's roof
const GROUND_RADIUS = 24, STREET_Y = 69;
// rests away from a station before a cart is pushed the other way
const REST_LIMIT = 3;

// Returns the blocks from pos to a station, along x plus along z.
const stationDistance = (pos, station) =>
  Math.abs(pos.x - station.dispenser[0])
  + Math.abs(pos.z - station.dispenser[2]);
// Returns whether pos (none counts as not) is at a station.
const nearStation = (pos, station) =>
  Boolean(pos) && stationDistance(pos, station) <= STATION_RADIUS;
// Returns the axis of a station's track: its two stop rails lie along
// it.
const axisOf = (station) =>
  (station.stop[0][0] === station.stop[1][0] ? "z" : "x");
// Returns which way along axis ("x" or "z") the station stop lies from
// pos: 1 or -1, and 1 when it is level with pos on that axis.
const heading = (pos, stop, axis) => {
  const [stopX, , stopZ] = stop.dispenser;
  return Math.sign(axis === "x" ? stopX - pos.x : stopZ - pos.z) || 1;
};

// Returns { axis, sign } for a push of a cart resting at pos toward
// station stop (times turn, 1 or -1): along a straight or sloped
// rail's shape; else (a curve, or no rail found) at a station along
// the station's track, and elsewhere along the axis on which stop is
// farther off.
function pushDirection({ pos, shape, station, stop, turn }) {
  const [stopX, , stopZ] = stop.dispenser;
  const axis = /east_west|ascending_(east|west)/.test(shape) ? "x"
    : /north_south|ascending_(north|south)/.test(shape) ? "z"
      : station ? axisOf(station)
        : Math.abs(stopX - pos.x) >= Math.abs(stopZ - pos.z) ? "x" : "z";
  return { axis, sign: heading(pos, stop, axis) * turn };
}

class Carts {
  // io: the server commands and waits the ride uses (replaced in tests)
  constructor(deps, io = { rcon, sleep }) {
    this.D = deps;
    this.io = io;
    this.active = null;
  }
  stations() { return this.D.behaviors.stationCarts ?? []; }
  nearestStation(p) {
    return this.stations().map((s) => [s, Math.abs(s.dispenser[0] - p.x) + Math.abs(s.dispenser[2] - p.z)]).sort((a, b) => a[1] - b[1])[0]?.[0] ?? null;
  }

  async usedSlots(pos) {
    const r = await rcon(`data get block ${pos.join(" ")} Items`);
    return new Set([...String(r ?? "").matchAll(/Slot: (\d+)b/g)].map((m) => +m[1]));
  }
  // put carts into a station chest (then its dispenser); returns how many fit
  async store(station, n) {
    let put = 0;
    for (const [pos, size] of [[station.chest, 27], [station.dispenser, 9]]) {
      const used = await this.usedSlots(pos);
      for (let i = 0; i < size && put < n; i++) {
        if (used.has(i)) continue;
        await rcon(`item replace block ${pos.join(" ")} container.${i} with minecraft:minecart 1`);
        put++;
      }
    }
    return put;
  }
  // keep each dispenser loaded from its chest
  async refill(station) {
    const d = await this.usedSlots(station.dispenser), c = [...(await this.usedSlots(station.chest))];
    let moved = 0;
    for (let i = 0; i < 9 && c.length; i++) {
      if (d.has(i)) continue;
      const j = c.shift();
      await rcon(`item replace block ${station.dispenser.join(" ")} container.${i} from block ${station.chest.join(" ")} container.${j}`);
      await rcon(`item replace block ${station.chest.join(" ")} container.${j} with minecraft:air`);
      moved++;
    }
    return moved;
  }
  // "press" the dispenser button: a cart rolls out onto the track next to the stop
  async dispense(station) {
    const [x, y, z] = station.dispenser;
    await this.refill(station);
    await rcon(`setblock ${x} ${y + 1} ${z} minecraft:redstone_block`);
    await sleep(1300);   // dispensers need the power on for a few ticks
    await rcon(`setblock ${x} ${y + 1} ${z} minecraft:stone_button[face=floor]`);
    await rcon(`playsound minecraft:block.dispenser.dispense block @a ${x} ${y} ${z} 1 1`);
    await sleep(400);
    const r = await rcon(`execute positioned ${x} ${y} ${z} as @e[type=minecraft:minecart,distance=..2.5,sort=nearest,limit=1] run data get entity @s UUID`);
    const m = String(r ?? "").match(/\[I; (-?\d+), (-?\d+), (-?\d+), (-?\d+)\]/);
    return m ? uuidFromInts(m.slice(1, 5).map(Number)) : null;
  }

  // Rides a bot (host) from station board to station alight, on the wall
  // railway or the mine line, by way of the stations in stops (as
  // travel.plan() gives them: the ones on the way, then alight; alight is
  // added when they leave it out): gets a cart out at board, or sets down the
  // one the bot carries when board has no dispenser button, gets in, and
  // pushes off toward the next stop. When the cart rests it pushes again: at
  // a station with its button held down (the stop rails brake a cart
  // otherwise), elsewhere turning round after REST_LIMIT rests that brought
  // it no nearer. It climbs back in if it fell out, and gets out within
  // STATION_RADIUS of alight. Returns true then; false when no cart came out,
  // no cart was near to climb back into, on cancel, or after maxMs. The rider
  // is never left sitting in a cart.
  async ride(host, board, alight, stops, maxMs) {
    const name = host.name, until = Date.now() + maxMs;
    const route = stops.at(-1) === alight ? stops : [...stops, alight];
    host.bot?.pathfinder?.setGoal(null);
    host.bot?.clearControlStates?.();
    if (board.button) {
      const cart = await this.dispense(board);
      if (!cart) return false;
      await this.io.rcon(`ride ${name} mount ${cart}`);
    } else {
      await this.io.rcon("summon minecraft:minecart "
        + board.dispenser.map((block) => block + 0.5).join(" "));
      if (!(await this.climbIn(name))) return false;
    }
    try {
      await this.io.sleep(600);
      const axis = axisOf(board);
      const [boardX, , boardZ] = board.dispenser;
      const start = { x: boardX, z: boardZ };
      await this.launch(name, board, heading(start, route[0], axis), axis);
      let next = 0, last = await this.cartPos(name), turn = 1, rests = 0;
      let best = last ? stationDistance(last, route[0]) : Infinity;
      while (Date.now() < until && !host.cancel) {
        await this.io.sleep(1000);
        const pos = await this.cartPos(name);
        if (nearStation(pos, alight)) return true;
        if (!pos) continue;
        // past a stop on the way: the next one is the mark now
        if (nearStation(pos, route[next])) {
          next++;
          best = stationDistance(pos, route[next]);
          turn = 1;
          rests = 0;
        }
        // a bot that just climbed back in has moved: push from the next
        // reading
        if (!(await this.riding(name))) {
          // no cart near to climb back into: the bot walks the rest
          if (!(await this.climbIn(name))) break;
          last = null;
          continue;
        }
        // getting nearer again: the way to the stop is the way ahead
        if (stationDistance(pos, route[next]) < best - 1) {
          best = stationDistance(pos, route[next]);
          turn = 1;
          rests = 0;
        }
        const rested = last
          && Math.hypot(pos.x - last.x, pos.z - last.z) < 0.25;
        last = pos;
        if (!rested) continue;
        const station = [...this.stations(), ...route, board]
          .find((stop) => nearStation(pos, stop));
        // a station launches the cart on toward the next stop
        if (station) {
          turn = 1;
          rests = 0;
        } else if (++rests >= REST_LIMIT) {
          turn = -turn;
          rests = 0;
        }
        const move = pushDirection({ pos, shape: this.railShape(pos),
          station, stop: route[next], turn });
        if (station) await this.launch(name, station, move.sign, move.axis);
        else await this.push(name, move.sign, move.axis);
      }
      log(name, `train ride to ${alight.name} gave up near`, last);
      return false;
    } finally {
      // a cart that rolls on without its rider blocks the track
      await this.io.rcon(`execute as ${name} on vehicle run data merge `
        + "entity @s {Motion:[0d,0d,0d]}");
      await this.io.rcon(`ride ${name} dismount`);
    }
  }
  // Returns the position of the cart the bot sits in, else of the bot
  // (a rider sits lower than the cart, below the rail's block); null
  // when neither can be read.
  async cartPos(name) {
    const cart = posOf(await this.io.rcon(
      `execute as ${name} on vehicle run data get entity @s Pos`));
    return cart ?? posOf(await this.io.rcon(`data get entity ${name} Pos`));
  }
  // Returns the rail shape at pos ("" when there is no rail there).
  railShape(pos) {
    const rail = this.D.team.blockAt(Math.floor(pos.x), Math.floor(pos.y),
      Math.floor(pos.z));
    return rail?.getProperties?.().shape ?? "";
  }
  // Pushes the bot's cart along axis, toward sign (1 or -1).
  push(name, sign, axis) {
    const speedX = axis === "x" ? PUSH_SPEED * sign : 0;
    const speedZ = axis === "z" ? PUSH_SPEED * sign : 0;
    return this.io.rcon(`execute as ${name} on vehicle run data merge `
      + `entity @s {Motion:[${speedX}d,0.0d,${speedZ}d]}`);
  }
  // Pushes with the station's button held down (a redstone block for a
  // moment), as a rider pressing it would; the button is always put back.
  // Only pushes when the station has no button.
  async launch(name, station, sign, axis) {
    if (!station.button) return this.push(name, sign, axis);
    const [x, y, z] = station.button;
    const button = this.D.team.blockAt(x, y, z);
    if (!button || !/button/.test(button.name)) {
      return this.push(name, sign, axis);
    }
    const state = Object.entries(button.getProperties?.() ?? {})
      .filter(([key]) => key !== "powered")
      .map(([key, value]) => `${key}=${value}`).join(",");
    await this.io.rcon(`setblock ${x} ${y} ${z} minecraft:redstone_block`);
    try {
      await this.push(name, sign, axis);
      await this.io.sleep(1000);
    } finally {
      await this.io.rcon(`setblock ${x} ${y} ${z} minecraft:${button.name}`
        + (state ? `[${state}]` : ""));
    }
  }
  // Returns whether the bot sits in a minecart.
  async riding(name) {
    const reply = await this.io.rcon(`execute as ${name} on vehicle`
      + " if entity @s[type=minecraft:minecart]");
    return /passed/i.test(String(reply));
  }
  // Gets the bot into the nearest cart within 4 blocks; returns whether
  // it now rides one
  async climbIn(name) {
    const reply = await this.io.rcon(`execute at ${name} as @e[type=minecraft:`
      + "minecart,distance=..4,sort=nearest,limit=1] run data get entity"
      + " @s UUID");
    const ints = String(reply ?? "")
      .match(/\[I; (-?\d+), (-?\d+), (-?\d+), (-?\d+)\]/);
    if (!ints) return false;
    const uuid = uuidFromInts(ints.slice(1, 5).map(Number));
    await this.io.rcon(`ride ${name} mount ${uuid}`);
    return this.riding(name);
  }

  // Takes the nearest empty cart within 4 blocks of the bot off the track,
  // and puts it into station's chest when that has one: else the bot
  // carries it.
  async putAway(name, station) {
    const reply = await this.io.rcon(`execute at ${name} run kill @e[type=`
      + "minecraft:minecart,distance=..4,sort=nearest,limit=1,"
      + "nbt=!{Passengers:[{}]}]");
    if (!/Killed/i.test(String(reply))) return;
    await this.io.rcon(`execute at ${name} run kill @e[type=minecraft:item,`
      + 'distance=..6,sort=nearest,limit=1,'
      + 'nbt={Item:{id:"minecraft:minecart"}}]');
    if (station.chest) await this.store(station, 1);
  }

  // Takes the empty carts off a line's track (boxes "x1 z1 x2 z2", y 10
  // to 80), but none with a human player within 6 blocks: a cart left there
  // stops every ride.
  // They go into station's chest, if there is one, as far as they fit.
  // Returns how many it took.
  async clearTrack(boxes, station) {
    let cleared = 0;
    for (const box of boxes) {
      const [x1, z1, x2, z2] = box.split(" ").map(Number);
      const reply = await this.io.rcon("execute as @e[type=minecraft:"
        + `minecart,x=${Math.min(x1, x2)},y=10,z=${Math.min(z1, z2)},`
        + `dx=${Math.abs(x2 - x1)},dy=70,dz=${Math.abs(z2 - z1)},`
        + "nbt=!{Passengers:[{}]}] run data get entity @s UUID");
      for (const uuid of uuidsOf(reply)) {
        if (await this.humanNear(uuid)) continue;
        const pos = posOf(await this.io.rcon(`data get entity ${uuid} Pos`));
        if (!pos) continue;
        const killed = await this.io.rcon(`kill ${uuid}`);
        if (!/Killed/i.test(String(killed))) continue;
        cleared++;
        // the item it drops, and no other
        await this.io.rcon(`execute positioned ${pos.x} ${pos.y} ${pos.z} `
          + "run kill @e[type=minecraft:item,distance=..2,sort=nearest,"
          + 'limit=1,nbt={Item:{id:"minecraft:minecart"}}]');
      }
    }
    if (!cleared) return 0;
    log("carts", `took ${cleared} empty carts off the track`);
    if (station.chest) await this.store(station, cleared);
    return cleared;
  }

  // Lets whatever is no player out of the city's minecarts, unless a human
  // player is within 6 blocks, and puts it on the nearest street, if one
  // is within GROUND_RADIUS. Returns how many got out.
  async freeRiders() {
    const riders = new Set();
    for (const { x1, z1, x2, z2 } of this.D.cityBoxes()) {
      const reply = await this.io.rcon("execute as @e[type=minecraft:"
        + `minecart,x=${x1},y=40,z=${z1},dx=${x2 - x1},dy=140,`
        + `dz=${z2 - z1}] on passengers unless entity `
        + "@s[type=minecraft:player] run data get entity @s UUID");
      for (const uuid of uuidsOf(reply)) riders.add(uuid);
    }
    let freed = 0;
    for (const uuid of riders) {
      if (await this.humanNear(uuid)) continue;
      const reply = await this.io.rcon(`data get entity ${uuid} Pos`);
      const pos = posOf(String(reply));
      if (!pos) continue;
      await this.io.rcon(`ride ${uuid} dismount`);
      freed++;
      const { routes } = this.D;
      const cell = routes.hasGrid() && routes.nearestWalkable(pos.x, pos.z,
        GROUND_RADIUS, STREET_Y);
      if (!cell) continue;
      const y = routes.grid.y[routes.idx(cell.x, cell.z)];
      await this.io.rcon(`tp ${uuid} ${cell.x + 0.5} ${y} ${cell.z + 0.5}`);
    }
    if (freed) log("carts", `let ${freed} riders out of the minecarts`);
    return freed;
  }
  // Returns whether a human player is within 6 blocks of the entity uuid.
  async humanNear(uuid) {
    for (const human of this.D.team.humans()) {
      const reply = await this.io.rcon(`execute at ${uuid} if entity `
        + `@a[name=${human},distance=..6]`);
      if (/passed/i.test(String(reply))) return true;
    }
    return false;
  }

  // empty minecarts anywhere in the city that nobody is about to use
  async emptyCarts() {
    const boxes = this.D.cityBoxes();
    const out = [];
    const seen = new Set();
    for (const b of boxes) {
      const r = await rcon(`execute as @e[type=minecraft:minecart,x=${b.x1},y=40,z=${b.z1},dx=${b.x2 - b.x1},dy=140,dz=${b.z2 - b.z1}] run data get entity @s UUID`);
      for (const m of String(r ?? "").matchAll(/\[I; (-?\d+), (-?\d+), (-?\d+), (-?\d+)\]/g)) {
        const uuid = uuidFromInts(m.slice(1, 5).map(Number));
        if (seen.has(uuid)) continue;
        seen.add(uuid);
        const rider = await rcon(`data get entity ${uuid} Passengers`);
        if (rider && !/Found no elements|No entity/i.test(rider)) continue;
        const pos = posOf(await rcon(`data get entity ${uuid} Pos`));
        if (!pos) continue;
        const busy = await rcon(`execute positioned ${pos.x} ${pos.y} ${pos.z} if entity @a[distance=..6]`);
        if (busy && /passed/i.test(busy)) continue;   // someone is standing by it (about to ride)
        out.push({ uuid, pos });
      }
    }
    return out;
  }

  // ---------------- minecart chase ----------------
  async chase(host, player, npcsOnly = false, minutes = 3) {
    const D = this.D;
    if (this.active || D.games.isOn()) return host.say("There's already a game going on!");
    const me = D.team.snapshot.players[player] ?? host.bot.entity.position;
    const station = this.nearestStation(me);
    if (!station) return host.say("I don't know where the train stations are.");
    const npcs = D.team.online().filter((m) => !m.sleepingNow && (!m.cfg.paid || m === host)).slice(0, 3);
    const riders = [...(npcsOnly || !player ? [] : [{ name: player, human: true }]), ...npcs.map((ai) => ({ name: ai.name, ai }))];
    if (riders.length < 2) return host.say("We need at least two riders for a minecart chase.");
    this.active = { kind: "cart chase", stopReason: null };
    D.games.active = this.active;
    for (const r of riders) if (r.ai) { r.ai.playing = true; r.ai.cancel = r.ai !== host && r.ai.running ? true : r.ai.cancel; }
    let it = riders.find((r) => r.ai) ?? riders[0];
    const caught = Object.fromEntries(riders.map((r) => [r.name, 0]));
    const title = (t, s = "") => rcon(`execute positioned ${station.dispenser.join(" ")} run title @a[distance=..400] title {"text":"${t}","color":"gold"}`)
      .then(() => s && rcon(`execute positioned ${station.dispenser.join(" ")} run title @a[distance=..400] subtitle {"text":"${s}","color":"yellow"}`));
    try {
      await host.say(`Minecart chase! Everyone meet at the ${station.name} platform. ${it.name} is IT first - IT's cart within 3 blocks of you tags you. ${minutes} minutes, fewest tags wins!`);
      await Promise.all(npcs.map((ai) => ai.gotoPlace(`${station.name} platform`).catch(() => {})));
      if (!npcsOnly && player) {
        const until = Date.now() + 120000;
        for (;;) {
          const p = D.team.snapshot.players[player];
          const [sx, sy, sz] = station.dispenser;
          if (p && Math.abs(p.x - sx) + Math.abs(p.z - sz) <= 10 && p.y >= sy - 2) break;
          if (Date.now() > until || this.active.stopReason) { await host.say(`Maybe later then, ${player} - the carts will wait at the station!`); return; }
          await sleep(2000);
        }
      }
      // runners roll out first, IT last
      const order = [...riders.filter((r) => r !== it), it];
      const axis = station.stop[0][0] === station.stop[1][0] ? "z" : "x";
      // everyone rides the same way round the loop; IT starts last and catches runners resting at stations
      const dirSign = Object.fromEntries(riders.map((r) => [r.name, 1]));
      const push = async (r, sign) => {
        const v = 0.9 * sign;
        await rcon(`execute as ${r.name} on vehicle run data merge entity @s {Motion:[${axis === "x" ? v : 0}d,0.0d,${axis === "z" ? v : 0}d]}`);
      };
      for (const r of order) {
        const cart = await this.dispense(station);
        if (!cart) { await host.say("The dispenser is out of carts!"); break; }
        if (r.human) {
          await host.say(`${r.name}, hop into the cart and press the button - go go go!`);
          const until = Date.now() + 40000;
          while (Date.now() < until) {
            const on = await rcon(`execute as ${r.name} on vehicle if entity @s[type=minecraft:minecart]`);
            if (on && /passed/i.test(on)) break;
            await sleep(1000);
          }
        } else {
          await rcon(`ride ${r.name} mount ${cart}`);
          await sleep(600);
          await push(r, dirSign[r.name]);
        }
        await sleep(r === it ? 0 : 3500);
      }
      await title(`${it.name} is IT!`, "Minecart chase");
      const endAt = Date.now() + minutes * 60000;
      const last = {};
      let safeUntil = Date.now() + 5000;
      while (Date.now() < endAt && !this.active.stopReason) {
        await sleep(1000);
        for (const r of riders.filter((x) => x.ai)) {
          const p = posOf(await rcon(`data get entity ${r.name} Pos`));
          if (!p) continue;
          const on = await rcon(`execute as ${r.name} on vehicle if entity @s[type=minecraft:minecart]`);
          if (!on || !/passed/i.test(on)) {
            // fell out (end of a stop): climb back into the nearest cart
            const c = await rcon(`execute at ${r.name} as @e[type=minecraft:minecart,distance=..4,sort=nearest,limit=1] run data get entity @s UUID`);
            const m = String(c ?? "").match(/\[I; (-?\d+), (-?\d+), (-?\d+), (-?\d+)\]/);
            if (m) await rcon(`ride ${r.name} mount ${uuidFromInts(m.slice(1, 5).map(Number))}`);
          } else if (last[r.name] && Math.hypot(p.x - last[r.name].x, p.z - last[r.name].z) < 0.25) {
            // stopped at a station: IT relaunches at once, runners take a breather first (so they can be caught)
            if (r === it || Math.random() < 0.35) {
              const blk = D.team.blockAt(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
              const shape = blk?.getProperties?.().shape ?? "";
              const ax = /east_west|ascending_east|ascending_west/.test(shape) ? "x" : /north_south|ascending_north|ascending_south/.test(shape) ? "z" : axis;
              const v = 0.9 * dirSign[r.name];
              await rcon(`execute as ${r.name} on vehicle run data merge entity @s {Motion:[${ax === "x" ? v : 0}d,0.0d,${ax === "z" ? v : 0}d]}`);
            }
          }
          last[r.name] = p;
        }
        if (Date.now() < safeUntil) continue;
        for (const r of riders) {
          if (r === it) continue;
          const hit = await rcon(`execute at ${it.name} if entity @a[name=${r.name},distance=..4]`);
          if (hit && /passed/i.test(hit)) {
            caught[r.name]++;
            it = r;
            safeUntil = Date.now() + 6000;
            await title(`${r.name} is IT!`, `tagged ${caught[r.name]} time${caught[r.name] > 1 ? "s" : ""}`);
            await rcon(`execute at ${r.name} run playsound minecraft:entity.experience_orb.pickup player @a ~ ~ ~ 1 0.8`);
            break;
          }
        }
      }
      const best = Math.min(...Object.values(caught));
      const winners = Object.keys(caught).filter((n) => caught[n] === best);
      await title(`${winners.join(" & ")} win${winners.length > 1 ? "" : "s"}!`, Object.entries(caught).map(([n, c]) => `${n} ${c}`).join("  "));
      await host.say(`Chase over! Tags: ${Object.entries(caught).map(([n, c]) => `${n} ${c}`).join(", ")}. ${winners.join(" & ")} win${winners.length > 1 ? "" : "s"}! I'll tidy the carts back into the stations.`);
    } finally {
      for (const r of riders.filter((x) => x.ai)) { await rcon(`ride ${r.name} dismount`); r.ai.playing = false; }
      this.active = null;
      D.games.active = null;
      log("carts", "chase finished");
    }
    host.enqueue({ type: "carts", duty: true, requestedAt: Date.now() });
  }
}

module.exports = { uuidsOf, posOf, Carts, pushDirection };
