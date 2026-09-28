// Games at the City Stadium: soccer with a sulfur-block ball (kick it by walking into it) and tag.
// Runs on the server with RCON so it works for Java and Bedrock players alike; the NPCs play too.
const { goals } = require("mineflayer-pathfinder");
const { Vec3 } = require("vec3");
const { log, sleep, rcon } = require("./core");

const PITCH = { x1: -24, x2: 24, z1: 145, z2: 177, y: 69 };
const CENTER = { x: 0, z: 161 };
const GOAL_Z = { south: 144, north: 178 };   // ball in one of these rows between the posts = goal
const BALL = "minecraft:yellow_concrete";
const NEAR_STADIUM = "x=-40,y=60,z=130,dx=80,dy=40,dz=70";

async function posOf(name) {
  const r = await rcon(`data get entity ${name} Pos`);
  const m = r?.match(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/);
  return m ? { x: +m[1], y: +m[2], z: +m[3] } : null;
}
const title = (text, color = "gold", sub = "") =>
  rcon(`title @a[${NEAR_STADIUM}] times 5 40 10`).then(() => rcon(`title @a[${NEAR_STADIUM}] subtitle {text:"${sub}",color:"white"}`))
    .then(() => rcon(`title @a[${NEAR_STADIUM}] title {text:"${text}",color:"${color}"}`));
const onPitch = (p) => p && p.x >= PITCH.x1 - 2 && p.x <= PITCH.x2 + 2 && p.z >= PITCH.z1 - 2 && p.z <= PITCH.z2 + 2;

class Games {
  constructor(team) {
    this.team = team;
    this.active = null;
  }
  isOn() { return !!this.active; }
  stop(reason = "stopped") { if (this.active) this.active.stopReason = reason; }

  async gather(host, npcs, player) {
    for (const ai of npcs) {
      ai.queue = []; ai.cancel = true; ai.bot.pathfinder.setGoal(null);
      ai.playing = true; ai.busy = { label: `playing ${this.active.kind} at the stadium` };
    }
    await sleep(600);
    for (const ai of npcs) ai.cancel = false;
    await Promise.all(npcs.map((ai, i) => ai.walkRoute({ x: -6 + i * 6, y: 69, z: 158 }, { label: "the stadium", noPaths: true }).catch(() => {})));
    if (!player) return true;
    let p = await posOf(player);
    if (!onPitch(p)) {
      await host.say(`We're on the pitch, ${player}! Come to the stadium at 0 69 161 - say "${host.name} take me to the stadium" if you want me to show you.`);
      const until = Date.now() + 180000;
      while (Date.now() < until && !this.active.stopReason) {
        await sleep(2000);
        p = await posOf(player);
        if (onPitch(p)) return true;
      }
      return false;
    }
    return true;
  }
  release(npcs) {
    for (const ai of npcs) { ai.playing = false; ai.busy = null; ai.bot.pathfinder.setGoal(null); ai.bot.clearControlStates(); }
  }

  // ---------------- soccer ----------------
  async soccer(host, player, npcsOnly = false) {
    if (this.active) { await host.say(`There's already a ${this.active.kind} game going on!`); return; }
    const npcs = this.team.online().filter((m) => !m.sleepingNow && (!m.cfg.paid || m === host));
    const humans = npcsOnly || !player ? [] : [player];
    this.active = { kind: "soccer" };
    // teams: humans + the first NPC attack north; the rest attack south (NPC-only: split the NPCs)
    const north = [...humans.map((h) => ({ name: h, human: true }))], south = [];
    npcs.forEach((ai, i) => {
      const side = humans.length ? (i === 0 && npcs.length > 1 ? north : south) : (i % 2 === 0 ? north : south);
      side.push({ name: ai.name, ai });
    });
    if (!south.length && north.length > 1) south.push(north.pop());
    const all = [...north, ...south];
    await host.say(`Soccer! ${north.map((p) => p.name).join(" & ")} attack the north goal, ${south.map((p) => p.name).join(" & ")} attack the south goal. Walk into the sulfur ball to kick it - first to 3 wins!`);
    if (!(await this.gather(host, npcs, humans[0]))) {
      await host.say("Maybe later then - the ball will be waiting!");
      this.release(npcs); this.active = null; return;
    }
    const score = { north: 0, south: 0 };
    const endAt = Date.now() + 6 * 60000 + 60000;
    const ball = { x: CENTER.x, z: CENTER.z, vx: 0, vz: 0, steps: 0, lastKick: 0, by: null };
    let lastGoalBy = "-";
    // score boards: the big board over the north stand, and labels on both goal posts (put back if missing)
    const setSigns = async () => {
      const left = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
      const msgs = `["SOCCER","North ${score.north} - ${score.south} South","${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left","goal: ${lastGoalBy}"]`;
      for (const [x, z, facing] of [[4, 145, "east"], [-4, 145, "west"], [4, 177, "east"], [-4, 177, "west"]]) {
        await rcon(`execute unless block ${x} 70 ${z} minecraft:oak_wall_sign run setblock ${x} 70 ${z} minecraft:oak_wall_sign[facing=${facing}]`);
        await rcon(`data merge block ${x} 70 ${z} {front_text:{messages:${msgs}}}`);
      }
      await rcon(`data merge block -3 81 185 {front_text:{messages:["NORTH","${score.north}","",""]}}`);
      await rcon(`data merge block 3 81 185 {front_text:{messages:["SOUTH","${score.south}","",""]}}`);
    };
    const placeBall = async (x, z) => { await rcon(`setblock ${x} ${PITCH.y} ${z} ${BALL}`); };
    const clearBall = async () => { await rcon(`setblock ${ball.x} ${PITCH.y} ${ball.z} minecraft:air`); };
    await setSigns();
    await placeBall(ball.x, ball.z);
    await title("KICK OFF!", "green", "first to 3 goals");
    let lastNpcThink = 0, lastSignUpdate = Date.now();
    const cellFree = async (x, z) => {
      if (x < PITCH.x1 - 1 || x > PITCH.x2 + 1) return false;
      const inGoal = (z === GOAL_Z.south || z === GOAL_Z.north) && Math.abs(x) <= 2;
      if (!inGoal && (z < PITCH.z1 || z > PITCH.z2)) return false;
      const r = await rcon(`execute if block ${x} ${PITCH.y} ${z} #minecraft:air`);
      if (r && /passed/i.test(r)) return true;
      const l = await rcon(`execute if block ${x} ${PITCH.y} ${z} minecraft:light`);
      return !!(l && /passed/i.test(l));
    };
    try {
      while (!this.active.stopReason && Date.now() < endAt && score.north < 3 && score.south < 3) {
        // where is everyone
        const pos = {};
        for (const p of all) pos[p.name] = p.ai ? p.ai.bot.entity?.position : await posOf(p.name);
        // kicks
        const bcx = ball.x + 0.5, bcz = ball.z + 0.5;
        for (const p of all) {
          const q = pos[p.name];
          if (!q) continue;
          const dx = bcx - q.x, dz = bcz - q.z, d = Math.hypot(dx, dz);
          if (d > 1.45 || Date.now() - ball.lastKick < 350) continue;
          let kx = dx / (d || 1), kz = dz / (d || 1);
          if (p.ai) {
            const goalZ = north.includes(p) ? GOAL_Z.north : GOAL_Z.south;
            const gx = (Math.random() - 0.5) * 3 - bcx, gz = goalZ + 0.5 - bcz, gd = Math.hypot(gx, gz);
            kx = gx / gd; kz = gz / gd;
            p.ai.bot.swingArm();
          }
          ball.vx = Math.abs(kx) > 0.38 ? Math.sign(kx) : 0;
          ball.vz = Math.abs(kz) > 0.38 ? Math.sign(kz) : 0;
          ball.steps = p.ai ? 5 : 7;
          ball.lastKick = Date.now();
          ball.by = p.name;
          await rcon(`playsound minecraft:entity.slime.jump block @a ${bcx} ${PITCH.y} ${bcz} 1 1.4`);
          break;
        }
        // roll
        if (ball.steps > 0 && (ball.vx || ball.vz)) {
          let nx = ball.x + ball.vx, nz = ball.z + ball.vz;
          const blockedByPlayer = Object.values(pos).some((q) => q && Math.floor(q.x) === nx && Math.floor(q.z) === nz);
          if (blockedByPlayer || !(await cellFree(nx, nz))) {
            if (await cellFree(ball.x - ball.vx, nz)) ball.vx = -ball.vx;
            else if (await cellFree(nx, ball.z - ball.vz)) ball.vz = -ball.vz;
            else { ball.vx = -ball.vx; ball.vz = -ball.vz; }
            nx = ball.x + ball.vx; nz = ball.z + ball.vz;
            if (!(await cellFree(nx, nz))) { ball.steps = 0; nx = ball.x; nz = ball.z; }
          }
          if (nx !== ball.x || nz !== ball.z) {
            await clearBall();
            ball.x = nx; ball.z = nz;
            await placeBall(nx, nz);
          }
          ball.steps--;
          // goal?
          if (Math.abs(ball.x) <= 2 && (ball.z === GOAL_Z.south || ball.z === GOAL_Z.north)) {
            const side = ball.z === GOAL_Z.north ? "north" : "south";
            score[side]++;
            lastGoalBy = ball.by ?? "?";
            await host.say(`GOAL by ${lastGoalBy}! North ${score.north} - ${score.south} South.`);
            await setSigns();
            await title("GOAL!", "gold", `${ball.by ?? "someone"} scores! North ${score.north} - ${score.south} South`);
            await rcon(`particle minecraft:firework ${ball.x} 71 ${ball.z} 1.5 1.5 1.5 0.15 120 force`);
            require("./context").getContext().events?.goalFireworks(ball.x, ball.z).catch(() => {});
            await rcon(`playsound minecraft:entity.firework_rocket.twinkle master @a[${NEAR_STADIUM}] 0 70 161 2 1`);
            const scorerAi = all.find((p) => p.name === ball.by)?.ai;
            if (scorerAi) scorerAi.emote("jump").catch(() => {});
            await sleep(2500);
            await clearBall();
            Object.assign(ball, { x: CENTER.x, z: CENTER.z, vx: 0, vz: 0, steps: 0 });
            await placeBall(ball.x, ball.z);
          }
        }
        // NPC players: get behind the ball, facing the goal they attack
        if (Date.now() - lastNpcThink > 700) {
          lastNpcThink = Date.now();
          for (const p of all.filter((x) => x.ai)) {
            const goalZ = north.includes(p) ? GOAL_Z.north : GOAL_Z.south;
            const toGoal = Math.sign(goalZ - ball.z) || 1;
            const tx = ball.x + 0.5 + (Math.random() - 0.5), tz = ball.z + 0.5 - toGoal * 1.2;
            p.ai.bot.pathfinder.setGoal(new goals.GoalNear(tx, PITCH.y, tz, 0.6), true);
          }
        }
        if (Date.now() - lastSignUpdate > 15000) { lastSignUpdate = Date.now(); await setSigns(); }
        await sleep(180);
      }
    } finally {
      if (score.north + score.south > 0) require("./context").getContext().events?.startStadiumFireworks(host, 10).catch(() => {});
      await clearBall();
      await setSigns().catch(() => {});
      const winner = score.north === score.south ? null : score.north > score.south ? north : south;
      await title(winner ? `${winner.map((p) => p.name).join(" & ")} WIN!` : "IT'S A DRAW!", "aqua", `North ${score.north} - ${score.south} South`);
      this.release(npcs);
      this.team.addWork({ by: host.name, type: "game", label: "soccer at the stadium", status: "done", x: 0, z: 161, result: `north ${score.north} - south ${score.south}` });
      this.active = null;
    }
    await host.say(`Great game! Final score: north ${score.north}, south ${score.south}.`);
  }

  // ---------------- tag ----------------
  async tag(host, player) {
    if (this.active) { await host.say(`There's already a ${this.active.kind} game going on!`); return; }
    const npcs = this.team.online().filter((m) => !m.sleepingNow && (!m.cfg.paid || m === host));
    this.active = { kind: "tag" };
    const players = [...(player ? [{ name: player }] : []), ...npcs.map((ai) => ({ name: ai.name, ai }))];
    let it = players.find((p) => p.ai) ?? players[0];
    const tagged = Object.fromEntries(players.map((p) => [p.name, 0]));
    await host.say(`Tag! ${it.name} is it first - stay inside the pitch lines. Game lasts 3 minutes!`);
    if (!(await this.gather(host, npcs, player))) { await host.say("Maybe later then!"); this.release(npcs); this.active = null; return; }
    await title(`${it.name} is IT!`, "red", "run!");
    let lastTag = Date.now(), freezeUntil = Date.now() + 3000, lastThink = 0;
    const endAt = Date.now() + 3 * 60000;
    try {
      while (!this.active.stopReason && Date.now() < endAt) {
        const pos = {};
        for (const p of players) pos[p.name] = p.ai ? p.ai.bot.entity?.position : await posOf(p.name);
        // tag check
        if (Date.now() - lastTag > 3000 && Date.now() > freezeUntil) {
          const itPos = pos[it.name];
          const victim = players.find((p) => p !== it && pos[p.name] && itPos && Math.hypot(pos[p.name].x - itPos.x, pos[p.name].z - itPos.z) < 1.8);
          if (victim) {
            tagged[victim.name]++;
            it = victim; lastTag = Date.now(); freezeUntil = Date.now() + 2500;
            await title("TAG!", "red", `${it.name} is it now!`);
            await rcon(`playsound minecraft:entity.experience_orb.pickup master @a[${NEAR_STADIUM}] 0 70 161 2 1.2`);
          }
        }
        // NPC behaviour: chase when it, flee when the chaser comes close, stay on the pitch
        if (Date.now() - lastThink > 800) {
          lastThink = Date.now();
          for (const p of players.filter((x) => x.ai)) {
            const bot = p.ai.bot, me = pos[p.name];
            if (!me) continue;
            if (p === it) {
              if (Date.now() < freezeUntil) { bot.pathfinder.setGoal(null); continue; }
              const targets = players.filter((o) => o !== it && pos[o.name]);
              const target = targets.sort((a, b) => Math.hypot(pos[a.name].x - me.x, pos[a.name].z - me.z) - Math.hypot(pos[b.name].x - me.x, pos[b.name].z - me.z))[0];
              if (target) bot.pathfinder.setGoal(new goals.GoalNear(pos[target.name].x, PITCH.y, pos[target.name].z, 0.5), true);
            } else {
              const c = pos[it.name];
              if (c && Math.hypot(c.x - me.x, c.z - me.z) < 9) {
                const fx = Math.max(PITCH.x1 + 1, Math.min(PITCH.x2 - 1, me.x + (me.x - c.x) * 1.5 + (Math.random() - 0.5) * 6));
                const fz = Math.max(PITCH.z1 + 1, Math.min(PITCH.z2 - 1, me.z + (me.z - c.z) * 1.5 + (Math.random() - 0.5) * 6));
                bot.pathfinder.setGoal(new goals.GoalNear(fx, PITCH.y, fz, 1), true);
              } else if (!onPitch({ x: me.x, z: me.z })) {
                bot.pathfinder.setGoal(new goals.GoalNear(CENTER.x, PITCH.y, CENTER.z, 3), true);
              }
            }
          }
        }
        await sleep(200);
      }
    } finally {
      const least = Object.entries(tagged).sort((a, b) => a[1] - b[1])[0];
      await title("TIME!", "aqua", `${least[0]} got tagged the least (${least[1]})`);
      this.release(npcs);
      this.team.addWork({ by: host.name, type: "game", label: "tag at the stadium", status: "done", x: 0, z: 161, result: JSON.stringify(tagged) });
      this.active = null;
    }
    await host.say(`That was fun! ${Object.entries(tagged).map(([n, c]) => `${n} tagged ${c}x`).join(", ")}.`);
  }
  // ---------------- Graywolf Lodge water park ----------------
  // Rebuilt 2026-09-16: two flume slides start on tower platforms (x=+-22..28, y=81, z=108..116), reached by the
  // straight quartz stairs at x=+-26..27 that rise from z=128 (y69) to z=117 (y80). The doorway is at (+-22, 81, 111)
  // and the water carries a rider from the run-in at x=+-21 down to the pool: x -15..15, z 111..129, water y64..68,
  // deck at y69. Exit: paddle to the south rim at z=130 and climb out onto the deck at z=131.
  slideSpec(side) {
    const sx = side === "east" ? 1 : -1;
    return {
      sx, side, name: side === "east" ? "Howler Slide" : "Wolf Slide",
      stairBase: { x: sx * 26.5, y: 69, z: 128.5 },
      platform: { x: sx * 25.5, y: 81, z: 112.5 },
      door: { x: sx * 22.5, y: 81, z: 111.5 },
    };
  }
  inPool(p) { return !!p && p.x > -15.5 && p.x < 15.5 && p.z > 110.5 && p.z < 129.5 && p.y < 69.2; }
  poolExit() { return { x: 0.5, y: 69, z: 131.5 }; }

  // paddle to the south rim and climb out onto the deck; falls back to the goTo hop if the pathfinder can't
  async swimOut(ai) {
    const { sleep } = require("./core");
    const bot = ai.bot, out = this.poolExit();
    bot.clearControlStates();
    await ai.goTo(out.x, out.y, out.z, 1.2, 30000);
    for (let i = 0; i < 5 && this.inPool(bot.entity.position); i++) {
      // still in the water: face the rim and swim-jump at it
      await bot.lookAt(new Vec3(out.x, 70, out.z), true).catch(() => {});
      bot.setControlState("forward", true); bot.setControlState("jump", true);
      await sleep(1500);
      bot.clearControlStates();
    }
    return !this.inPool(bot.entity.position);
  }

  async waterslide(ai, player = null) {
    const { sleep, rcon, log } = require("./core");
    const bot = ai.bot;
    const side = ai.name === "Laguna" ? "east" : ai.name === "Qwen" ? "west" : (Math.random() < 0.5 ? "east" : "west");
    const S = this.slideSpec(side);
    ai.playing = true; ai.busy = { label: `riding the ${S.name}` };
    let result = "played on water slides", arrived = false, out = false;
    try {
      await ai.say(`I'm heading up to the ${S.name}! Last one down is a rotten egg!`);
      await ai.walkRoute(S.stairBase, { label: "the slide stairs", noPaths: true });
      if (ai.cancel) return "cancelled";
      // straight 1:1 staircase up to the platform, then the doorway onto the flume
      await ai.goTo(S.platform.x, S.platform.y, S.platform.z, 1.5, 45000);
      await ai.goTo(S.door.x, S.door.y, S.door.z, 0.8, 20000);
      bot.pathfinder.setGoal(null);
      await bot.lookAt(new Vec3(0, S.door.y + 0.6, S.door.z), true).catch(() => {});
      bot.setControlState("forward", true); await sleep(900); bot.setControlState("forward", false);
      await ai.say("Wheeee!");
      // hands off: the flume does the rest
      const t0 = Date.now();
      while (Date.now() - t0 < 45000 && !ai.cancel) {
        await sleep(1000);
        if (this.inPool(bot.entity.position)) { arrived = true; break; }
      }
      const p = bot.entity.position;
      log(ai.name, `${S.name}: ${arrived ? "splashed into the pool" : "did not reach the pool"} after ${((Date.now() - t0) / 1000).toFixed(0)}s at ${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)}`);
      if (arrived) {
        await rcon(`playsound minecraft:entity.player.splash player @a ${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)} 1 1`);
        await ai.say(player ? `${player}, that was a rush! The ${S.name} is amazing!` : `Whoa, what a splash! The ${S.name} never gets old.`);
        // a few strokes in the pool, then out at the south rim
        await ai.goTo(-S.sx * 6, 68, 121, 1.5, 15000).catch(() => {});
      } else {
        result = "slide ride failed";
        await ai.say(`Hmm, I got stuck on the ${S.name} - someone should check the water.`);
      }
      out = await this.swimOut(ai);
      if (!out) log(ai.name, "could not climb out of the pool");
    } finally {
      ai.playing = false; ai.busy = null; bot.clearControlStates();
    }
    this.team?.addWork({ by: ai.name, type: "play", label: `rode the ${S.name} at Graywolf Lodge${arrived ? "" : " (got stuck)"}`, status: arrived ? "done" : "blocked", x: S.sx * 24, z: 111 });
    return result;
  }

  // a swim: in at the south rim, three laps across the pool, out again
  async swim(ai, player = null) {
    const { sleep, log } = require("./core");
    const bot = ai.bot, out = this.poolExit();
    ai.playing = true; ai.busy = { label: "swimming in the lodge pool" };
    let laps = 0;
    try {
      await ai.say("Time for a swim in the lodge pool!");
      await ai.walkRoute(out, { label: "the pool", noPaths: true });
      if (ai.cancel) return "cancelled";
      await bot.lookAt(new Vec3(0.5, 68, 125), true).catch(() => {});
      bot.setControlState("forward", true); await sleep(1200); bot.setControlState("forward", false);
      for (let i = 0; i < 3 && this.inPool(bot.entity.position); i++) {
        await ai.goTo(-10, 68, 118 + i * 3, 1.5, 20000);
        await ai.goTo(10, 68, 118 + i * 3, 1.5, 20000);
        laps++;
      }
      log(ai.name, `swam ${laps} laps in the pool`);
      await ai.say(laps ? (player ? `${player}, the water's perfect - come in!` : `Ahh, ${laps} laps. The water's perfect!`) : "I couldn't get into the pool from here.");
      await this.swimOut(ai);
    } finally {
      ai.playing = false; ai.busy = null; bot.clearControlStates();
    }
    this.team?.addWork({ by: ai.name, type: "play", label: `swam ${laps} laps in the Graywolf Lodge pool`, status: laps ? "done" : "blocked", x: 0, z: 120 });
    return laps ? "swam in the pool" : "swim failed";
  }
}

module.exports = { Games };
