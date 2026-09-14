// The only place that decides what NPCs do on their own.
//  - HARD LIMIT: each NPC starts at most one self-chosen (agenda) activity every schedules.autonomousMinutes.
//  - Standing duties the players explicitly asked for run on their own cadence, each done by one NPC.
//  - At night everyone goes to bed (so the players can sleep); anything a player asked for in the last 5 minutes is left alone.
//  - A player's request always interrupts agenda activities (see enqueueHuman in npc.js); the skipped activity is not resumed.
const { log } = require("./core");

class Scheduler {
  constructor(D) { this.D = D; }

  start() {
    const { team, behaviors } = this.D;
    const S = behaviors.schedules;
    const now = Date.now(), min = 60000;
    // stagger the first run of every duty so they don't all fire at startup
    team.schedule.advice ??= now - ((S.adviceHours ?? 6) * 60 - 60) * min;
    team.schedule.review ??= now - ((S.reviewMinutes ?? 60) - 10) * min;   // first boss review ~10 min after start
    const seed = { villagerCheck: S.villagerCheckMinutes - 8, mayorReport: S.mayorReportMinutes - 4, garden: S.gardenMinutes - 12, animals: S.animalCareMinutes - 16, inventory: S.inventoryMinutes };
    for (const [k, ago] of Object.entries(seed)) team.schedule[k] ??= now - ago * min;
    for (const f of behaviors.friendships) team.schedule[`friend:${f.a}:${f.b}`] ??= now - (S.friendshipMinutes / 2 - 20) * min;
    [...team.members.keys()].forEach((n, i) => { team.schedule[`auto:${n}`] ??= now - (S.autonomousMinutes - 6 - i * 7) * min; });
    team.persist();
    setInterval(() => this.tick().catch((e) => log("scheduler", "tick failed:", e.message)), 20000);
    setInterval(() => team.track().catch(() => {}), (S.trackSeconds ?? 5) * 1000);
    setInterval(() => team.persist(), 30000);
  }

  async tick() {
    const { team, behaviors, routes, inventory } = this.D;
    const S = behaviors.schedules;
    const online = team.online();
    if (!online.length) return;
    const t = await this.D.dayTime();
    const night = t !== null && t >= 12542 && t <= 23460;
    if (this.D.carts?.active) return;   // a minecart chase is running

    if (team.due("pets", S.petCheckMinutes)) { team.mark("pets"); for (const m of online) m.ensurePet().catch(() => {}); }
    if (team.due("inventory", S.inventoryMinutes)) { team.mark("inventory"); inventory.refresh().catch(() => {}); }
    // bookkeeping (no NPC activity): animal census, villager beds, where humans sleep
    const { animals, beds, villagers } = this.D;
    if (team.due("animalCensus", S.animalCensusMinutes ?? 30)) { team.mark("animalCensus"); animals.census().catch((e) => log("animals", "census failed:", e.message)); }
    if (team.due("bedSync", 10)) { team.mark("bedSync"); beds.syncVillagers(villagers.list()); }
    if (this.D.news && team.humans().length) this.D.news.gossipTick().catch(() => {});
    if (this.D.news && team.due("gazetteLectern", 1)) { team.mark("gazetteLectern"); this.D.news.ensureLectern(team.due("gazetteSign", 10) && (team.mark("gazetteSign"), true)).catch(() => {}); }
    if (night && team.humans().length) {
      const displaced = await beds.watchHumans(team.humans()).catch(() => []);
      for (const d of displaced) {
        if (d.kind === "villager" && d.uuid) {
          // the villager forgets that bed and finds another free one by itself
          await require("./core").rcon(`data remove entity ${d.uuid} Brain.memories."minecraft:home"`);
          team.addWork({ by: "town", type: "bed", label: `${d.human} sleeps in ${d.name}'s old bed; ${d.name} will find a new one`, status: "done", x: d.bed.x, z: d.bed.z });
        } else if (d.kind === "npc") {
          const m = team.get(d.name);
          team.addWork({ by: d.name, type: "bed", label: `${d.human} took my bed, I'll use another one`, status: "done", x: d.bed.x, z: d.bed.z });
          if (m?.sleepingNow) { m.cancel = true; }
          if (m) m.say(`${d.human} is sleeping in my bed - no problem, I'll find another one.`).catch(() => {});
        }
      }
    }

    if (night) {
      for (const m of online) {
        if (m.sleepingNow || m.playing) continue;
        const cur = m.current;
        if (cur?.requestedAt && Date.now() - cur.requestedAt < 5 * 60000) continue;
        if (cur?.type === "sleep" || m.queue.some((q) => q.type === "sleep")) continue;
        if (m.running) { m.cancel = true; m.queue = []; }
        m.enqueue({ type: "sleep" });
      }
      return;
    }

    const free = (m) => m.bot?.entity && !m.running && !m.playing && !m.sleepingNow;
    // paid NPCs never start anything on their own - they only work when a player calls them
    const unpaid = (m) => !m.cfg?.paid;
    // admin.json: one-off jobs queued by the operator, e.g. {"jobs":[{"npc":"Laguna","type":"makelabels"}]}
    const adminPath = require("path").join(__dirname, "..", "admin.json");
    const admin = require("./core").readJSON(adminPath, null);
    if (admin?.jobs?.length) {
      require("fs").unlinkSync(adminPath);
      for (const j of admin.jobs) { const m = team.get(j.npc); if (m) { m.enqueue({ ...j, requestedAt: Date.now() }); log("scheduler", `admin job for ${m.name}: ${j.type}`); } }
    }
    const duties = [];
    const mayor = team.get(behaviors.roles?.mayor);
    // status reports and the Gazette are the reporter's job (cheap model); the boss/mayor only reviews and delegates hourly
    const reporter = team.get(behaviors.roles?.reporter) ?? mayor;
    if (reporter && team.humans().length && team.due("mayorReport", S.mayorReportMinutes)) duties.push({ key: "mayorReport", who: reporter, paidOk: true, task: { type: "report" } });
    if (mayor && team.humans().length && team.due("review", S.reviewMinutes ?? 60)) duties.push({ key: "review", who: mayor, paidOk: true, task: { type: "review" } });
    if (team.due("villagerCheck", S.villagerCheckMinutes)) duties.push({ key: "villagerCheck", rotate: true, task: { type: "villagers" } });
    if (reporter && team.humans().length && team.due("news", S.newsMinutes ?? 60)) duties.push({ key: "news", who: reporter, paidOk: true, task: { type: "news", text: "write" } });
    for (const f of behaviors.friendships) {
      const k = `friend:${f.a}:${f.b}`;
      if (!team.due(k, S.friendshipMinutes / 2)) continue;
      const aTurn = !team.schedule[`${k}:bturn`];
      duties.push({ key: k, who: team.get(aTurn ? f.a : f.b), task: { type: "kindness", friend: aTurn ? f.b : f.a }, after: () => { team.schedule[`${k}:bturn`] = aTurn; } });
    }
    if (team.due("garden", S.gardenMinutes)) duties.push({ key: "garden", prefer: "Laguna", task: { type: "garden" } });
    if (team.due("animals", S.animalCareMinutes)) duties.push({ key: "animals", prefer: "Laguna", task: { type: "animals" } });
    if (team.due("remap", routes.hasGrid() ? S.remapHours * 60 : 10)) duties.push({ key: "remap", rotate: true, task: { type: "remap" } });
    if (team.due("maintenance", S.maintenanceMinutes ?? 60)) duties.push({ key: "maintenance", rotate: true, task: { type: "maintenance" } });
    if (team.due("carts", S.cartCleanupMinutes ?? 60)) {
      const stray = await this.D.carts.emptyCarts().catch(() => []);
      if (stray.length) duties.push({ key: "carts", rotate: true, task: { type: "carts" } });
      else team.mark("carts");
    }
    if (!this.D.labels.all().length && require("fs").existsSync(require("path").join(__dirname, "..", "doors.json")) && this.D.villagers.list().length && team.due("makelabels", 30)) {
      duties.push({ key: "makelabels", prefer: "Laguna", task: { type: "makelabels" } });
    }

    // the main brain (a paid NPC) advises the mayor every few hours - the one scheduled job a paid NPC does
    const adv = behaviors.advice;
    if (adv && adv.enabled !== false && team.due("advice", (adv.everyHours ?? S.adviceHours ?? 6) * 60)) {
      const brain = team.get(adv.from);
      if (brain && free(brain)) duties.push({ key: "advice", who: brain, paidOk: true, task: { type: "advice" } });
    }
    for (const d of duties) {
      const candidates = online.filter(free).filter(unpaid);
      let who = d.who ?? null;
      if (!who) who = (d.prefer && candidates.find((m) => m.name === d.prefer)) || (d.rotate ? team.rotate(d.key, candidates) : candidates[0]);
      if (!who || !free(who) || (!unpaid(who) && !d.paidOk)) continue;
      team.mark(d.key);
      d.after?.();
      who.enqueue({ ...d.task, duty: true });
      log("scheduler", `${who.name} -> ${d.key}`);
    }

    // after walking over to someone off the paths, head back to the nearest path once they've moved on
    for (const m of online.filter(free)) {
      if (!m.offPathSince || Date.now() - m.offPathSince < 60000) continue;
      const me = m.bot.entity.position;
      const near = Object.values(team.snapshot.players).some((p) => Math.hypot(p.x - me.x, p.z - me.z) < 8);
      if (near) continue;
      m.offPathSince = null;
      m.enqueue({ type: "topath" });
    }
    // shared to-do list: player-requested jobs, one at a time per NPC, oldest first (never the paid NPCs unless assigned)
    const todo = this.D.todo;
    if (todo && team.due("todoPick", 1)) {
      team.mark("todoPick");
      if (team.due("todoSweep", 5)) {
        team.mark("todoSweep");
        todo.sweepBlocked();
      }
      const busyTodo = new Set(todo.data.items.filter((i) => i.status === "working").map((i) => i.assignee));
      for (const m of online.filter(free)) {
        if (busyTodo.has(m.name)) continue;
        const item = todo.nextFor(m.name, {
          pos: m.bot?.entity?.position,
          role: m.cfg?.personality,
          allPlaces: () => this.D.allPlaces?.() || {},
        });
        if (!item || (m.cfg?.paid && item.assignee !== m.name)) continue;
        if (item.assignee && item.assignee !== m.name) continue;
        todo.update(item.id, { status: "claimed", assignee: m.name }, `${m.name} picked it up`);
        m.enqueue({ type: "todo", item: item.id, requestedAt: Date.now() });
        log("scheduler", `${m.name} -> to-do #${item.id}`);
        busyTodo.add(m.name);
        break;
      }
      // anything stuck "working" for over an hour goes back on the list
      for (const i of todo.data.items) if (["working", "claimed"].includes(i.status) && Date.now() - Date.parse(i.updated ?? i.created) > 3600000) todo.update(i.id, { status: "open", assignee: null }, "reopened (took too long)");
    }
    for (const m of online.filter(free).filter(unpaid)) {
      const key = `auto:${m.name}`;
      if (!team.due(key, S.autonomousMinutes)) continue;
      const slot = t !== null ? m.agendaSlot(t) : null;
      if (!slot || slot.do === "sleep") continue;
      // random social event: now and then an NPC skips its agenda slot to hang out with a player for a little while
      const soc = behaviors.social ?? {};
      const someoneVisited = Date.now() - (team.schedule.lastSocial ?? 0) < (soc.minMinutesBetween ?? 20) * 60000;
      if (team.humans().length && !someoneVisited && Math.random() < (soc.chance ?? 0.25)) {
        team.mark(key);
        team.schedule.lastSocial = Date.now();
        m.enqueue({ type: "social", agenda: true });
        log("scheduler", `${m.name} -> random social visit (skipping: ${slot.label})`);
        continue;
      }
      team.mark(key);
      m.enqueue({ type: "agenda", slot, agenda: true });
      log("scheduler", `${m.name} -> agenda: ${slot.label}`);
    }
  }
}

module.exports = { Scheduler };
