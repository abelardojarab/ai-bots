// Minecarts on the wall railway: station dispensers + cart chests (behaviors.stationCarts), finding abandoned carts,
// and the minecart chase game (IT rides after the others; a cart within 3 blocks tags you).
const { log, sleep, rcon } = require("./core");

const uuidFromInts = (ints) => ints.map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
const posOf = (s) => { const m = s?.match(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/); return m ? { x: +m[1], y: +m[2], z: +m[3] } : null; };

class Carts {
  constructor(D) { this.D = D; this.active = null; }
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

module.exports = { Carts };
