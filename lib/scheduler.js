// The only place that decides what NPCs do on their own.
//  - HARD LIMIT: each NPC starts at most one self-chosen (agenda) activity every schedules.autonomousMinutes.
//  - Standing duties the players explicitly asked for run on their own cadence, each done by one NPC.
//  - At night everyone goes to bed (so the players can sleep); anything a player asked for in the last 5 minutes is left alone.
//  - A player's request always interrupts agenda activities (see enqueueHuman in npc.js); the skipped activity is not resumed.
//  - What the night interrupts goes on in the morning (lib/npc/nightrest.js).
const { log, rcon } = require("./core");
const { signAuthor } = require("./operators");
const { host } = require("./welcome");
const { dayPhase } = require("./villagers");
const { mealAt } = require("./npc/meals");
const { assign } = require("./assign");
const machines = require("./machines");

const MEAL_MINUTES = 5;   // longer than a mealtime, shorter than a short day
// what a duty costs an NPC: the blocks to walk, and in blocks too:
const AGAIN = 200;         // it did this duty last, and it is no favourite
const PREFERRED = -150;    // the duty is its favourite

// Returns the machine-check interval in minutes: 360 when
// schedules.machineCheckMinutes is undefined or null. Any other value
// must be a finite number above 0, so a typo in the config cannot
// fire the check on every tick or silence it forever; it throws.
function machineCheckMinutes(schedules) {
  const value = schedules.machineCheckMinutes;
  if (value === undefined || value === null) return 360;
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error("schedules.machineCheckMinutes must be a finite "
      + `number above 0, got ${value}`);
  }
  return value;
}


class Scheduler {
  constructor(D) { this.D = D; }

  // Runs checkAll once and files a Glimmer to-do and an open work-log
  // entry for each failed machine, once per machine: a machine that
  // stays broken does not pile up duplicates every 6 hours. A checkAll
  // failure is logged here and never stops the rest of the tick. When
  // checkAll reports rconDown, it logs that RCON is not answering and
  // returns without filing anything.
  async machineCheck() {
    let outcome;
    try {
      outcome = await machines.checkAll();
    } catch (error) {
      log("machines", "machine check failed:", error?.message ?? error);
      return;
    }
    if (outcome.rconDown) {
      log("machines", "RCON not answering, check skipped");
      return;
    }
    const { checked, failures } = outcome;
    const failedNames = failures.map((machine) => machine.name)
      .join(", ") || "none";
    log("machines", `${checked} checked, ${failures.length} failed:`
      + ` ${failedNames}`);
    const openTodos = this.D.todo.open().map((item) => item.text);
    const openWorkLabels = new Set(this.D.team.work.entries
      .filter((entry) => entry.type === "machine" && entry.status === "open")
      .map((entry) => entry.label));
    for (const machine of failures) {
      const notes = machine.lastTest?.notes;
      const title = `fix ${machine.name}`;
      if (!openTodos.some((text) =>
          text === title || text.startsWith(`${title}: `))) {
        const text = `${title}${notes ? `: ${notes}` : ""}`;
        this.D.todo.add(text, "machines", { assignee: "Glimmer" });
        openTodos.push(text);
      }
      const workLabel = `${machine.name} failed its check`;
      if (!openWorkLabels.has(workLabel)) {
        this.D.team.addWork({ by: "machines", type: "machine",
          label: workLabel, status: "open" });
        openWorkLabels.add(workLabel);
      }
    }
  }

  start() {
    const { team, behaviors } = this.D;
    const S = behaviors.schedules;
    const now = Date.now(), min = 60000;
    // stagger the first run of every duty so they don't all fire at startup
    team.schedule.advice ??= now - ((S.adviceHours ?? 6) * 60 - 60) * min;
    team.schedule.review ??= now - ((S.reviewMinutes ?? 60) - 10) * min;   // first boss review ~10 min after start
    const seed = { villagerCheck: S.villagerCheckMinutes - 8, mayorReport: S.mayorReportMinutes - 4, garden: S.gardenMinutes - 12, animals: S.animalCareMinutes - 16, inventory: S.inventoryMinutes, farm: (S.farmMinutes ?? 10) - 2 };
    for (const [k, ago] of Object.entries(seed)) team.schedule[k] ??= now - ago * min;
    for (const f of behaviors.friendships) team.schedule[`friend:${f.a}:${f.b}`] ??= now - (S.friendshipMinutes / 2 - 20) * min;
    [...team.members.keys()].forEach((n, i) => { team.schedule[`auto:${n}`] ??= now - (S.autonomousMinutes - 6 - i * 7) * min; });
    team.persist();
    setInterval(() => this.tick().catch((e) => log("scheduler", "tick failed:", e.message)), 20000);
    setInterval(() => team.track().catch(() => {}), (S.trackSeconds ?? 5) * 1000);
    if (this.D.ambient) { log("scheduler", "ambient audio engine active (tick every 3s)"); setInterval(() => this.D.ambient.tick().catch((e) => log("ambient", "tick error:", e.message)), 3000); }
    setInterval(() => team.persist(), 30000);
  }

  async checkMessageBoard(online) {
    const { team, behaviors } = this.D;
    const b = behaviors.messageBoard;
    const raw = await rcon(`data get block ${b.x} ${b.y} ${b.z} front_text.messages`);
    const lines = [...(raw?.matchAll(/"((?:[^"\\]|\\.)*)"/g) ?? [])].map((m) => m[1]);
    const blank = ["Gemini,", "(write your", "message here)"];
    const readMark = "read \u2713";
    if (lines.every((l, i) => l === (blank[i] ?? "") || l === readMark)) return;   // still the placeholder or already handled
    const text = lines.filter((l) => l && l !== readMark).join(" ").trim();
    if (!text) return;
    // the snapshot also has who left in the last 2 minutes
    const player = signAuthor(behaviors,
      [...team.humans(), ...Object.keys(team.snapshot.players)]);
    log("scheduler",
      `message board from ${player ?? "nobody known"}: "${text}"`);
    // wiped unread when nobody is known: it would count as the next player's
    if (player) for (const npc of online) npc.onChat(player, text);
    await rcon(`data merge block ${b.x} ${b.y} ${b.z} {front_text:{messages:["\\"Gemini,\\"","\\"(write your\\"","\\"message here)\\"","\\"${readMark}\\""]}}`);
  }

  async tick() {
    const { team, behaviors, routes, inventory } = this.D;
    const S = behaviors.schedules;
    const online = team.online();
    if (!online.length) return;
    const free = (member) => member.bot?.entity && !member.running
      && !member.playing && !member.sleepingNow;
    // paid NPCs never start anything on their own - they only work when a
    // player calls them
    const unpaid = (member) => !member.cfg?.paid;

    // Message board: a sign near the player's home the player can edit by hand, for when whisper/chat is failing
    // (e.g. the Bedrock/Geyser chat bug). Read like a normal public chat line, with the same addressing rules
    // (say a bot's name first, e.g. "Gemini, ..."), so no new command-parsing path is needed - onChat() does the rest.
    // Checked before anything else in tick() so it still works at night or mid-cart-chase.
    if (behaviors.messageBoard && team.due("messageBoard", S.messageBoardMinutes ?? 0.25)) {
      team.mark("messageBoard");
      await this.checkMessageBoard(online).catch((e) => log("scheduler", "message board check failed:", e.message));
    }

    // a player in bed waits for this, so it runs in every tick
    await this.D.nightWatch.tick(team.humans()).catch((error) =>
      log("scheduler", "night watch failed:", error.message));

    const t = await this.D.dayTime();
    const night = t !== null && t >= 12542 && t <= 23460;
    if (this.D.carts?.active) return;   // a minecart chase is running

    if (team.due("pets", S.petCheckMinutes)) { team.mark("pets"); for (const m of online) m.ensurePet().catch(() => {}); }
    if (team.due("inventory", S.inventoryMinutes)) { team.mark("inventory"); inventory.refresh().catch(() => {}); }
    // bookkeeping (no NPC activity): animal census, villager beds, where humans sleep
    const { animals, beds, villagers } = this.D;
    if (team.due("animalCensus", S.animalCensusMinutes ?? 30)) { team.mark("animalCensus"); animals.census().catch((e) => log("animals", "census failed:", e.message)); }
    if (team.due("bedSync", 10)) { team.mark("bedSync"); beds.syncVillagers(villagers.list()); }
    // structure atlas: who has been to which village/dungeon (every 3 min), and new structures from the cartographers (twice a day)
    const atlas = this.D.structures;
    if (atlas && team.due("atlasVisits", 3)) {
      team.mark("atlasVisits");
      atlas.checkVisits().then((hits) => { for (const h of hits) team.addWork({ by: h.who, type: "expedition", label: `visited ${h.s.name} (${atlas.info(h.s).kind})`, status: "done", x: h.s.x, z: h.s.z }); }).catch((e) => log("atlas", "visit check failed:", e.message));
    }
    if (atlas && team.due("atlasDiscover", S.atlasDiscoverMinutes ?? 720)) { team.mark("atlasDiscover"); atlas.discover().catch((e) => log("atlas", "discover failed:", e.message)); }
    if (team.due("dailyBedCheck", S.dailyBedCheckMinutes ?? 20)) {
      team.mark("dailyBedCheck");
      // human beds and every NPC's home bed (the registry stores the bed HEAD; NPC-owned beds are protected inside
      // dailyBedCheck too). The old hard-coded list pointed at bed feet and at the wrong house for Qwen, so villagers
      // took the NPCs' beds and the NPCs dropped beds on the street.
      const protectedBeds = [
        { x: -44, y: 69, z: 19 }, // DaddyAbe79
        ...Object.keys(this.D.state.houses ?? {}).map((n) => beds.ownedBy(n)).filter(Boolean),
      ];
      const get = (x, y, z) => { const b = team.blockAt(x, y, z); if (!b) return null; const p = b.getProperties?.() ?? {}; const k = ["facing", "half", "type", "open"].filter((q) => p[q] !== undefined); return b.name + (k.length ? `[${k.map((q) => `${q}=${p[q]}`).join(",")}]` : ""); };
      await beds.dailyBedCheck(villagers.list(), protectedBeds, get).catch((e) => log("beds", "daily bed check error:", e.message));
    }
    if (team.due("machineCheck", machineCheckMinutes(S))) {
      team.mark("machineCheck");
      await this.machineCheck();
    }
    // Baby villager care: if a kid is in town, dispatch an NPC to welcome and protect them
    const kids = villagers.list().filter((v) => v.isBaby && (!v.lastHelped || Date.now() - v.lastHelped > 15 * 60000));
    if (kids.length) {
      const kid = kids[0];
      const helper = online.filter(free).filter(unpaid)[0];
      if (helper) {
        kid.lastHelped = Date.now();
        villagers.save();
        helper.enqueue({ type: "helpkid", villager: kid.name, uuid: kid.uuid, duty: true });
        log("scheduler", `${helper.name} -> helping baby villager ${kid.name}`);
      }
    }
    if (this.D.news && team.humans().length) this.D.news.gossipTick().catch(() => {});
    // the library floors' librarians greet the players near them
    if (this.D.librarians && team.humans().length) {
      this.D.librarians.greetTick().catch((error) =>
        log("librarians", "greeting failed:", error.message));
    }
    if (this.D.lessons && team.due("lessonsDistill", 60)) { team.mark("lessonsDistill"); this.D.lessons.distill().catch((e) => log("lessons", "distill failed:", e.message)); }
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

    this.D.welcome.note(team.humans());

    // animals climb over a fence within minutes: this check is commands
    // only and keeps no NPC from its work
    if (online.length && team.due("penCheck", S.penCheckMinutes ?? 2)) {
      team.mark("penCheck");
      online[0].tidyPens().catch((error) =>
        log("scheduler", "pen check failed:", error.message));
      online[0].shutDoors().catch((error) =>
        log("scheduler", "door check failed:", error.message));
      this.D.mounts.tendAll().catch((error) =>
        log("scheduler", "boats and horse check failed:", error.message));
    }

    if (night) {
      // the villager check is a daytime duty of an NPC, and at night the
      // NPCs sleep: run it here so wandering workers go home to bed. Its
      // own timer, so the day check's does not keep it from running, and
      // only in the check's night (not in the last of the scheduler's)
      if (dayPhase(t) === "night"
        && team.due("villagerNightCheck", S.villagerCheckMinutes)) {
        team.mark("villagerNightCheck");
        villagers.check("town", dayPhase(t)).catch((error) => {
          log("villagers", "night check failed:", error.message);
        });
      }
      // the Town Knowledge room in the library: rewrite the books whose
      // notes changed, and back the notes up (lib/knowledgeroom.js)
      if (this.D.knowledge && team.due("knowledgeRoom",
        S.knowledgeRoomMinutes ?? 20)) {
        team.mark("knowledgeRoom");
        this.D.knowledge.refresh().catch((error) =>
          log("library", "knowledge room failed:", error.message));
      }
      for (const m of online) {
        if (m.sleepingNow || m.playing) continue;
        const cur = m.current;
        if (cur?.requestedAt && Date.now() - cur.requestedAt < 5 * 60000) continue;
        if (cur?.type === "sleep" || m.queue.some((q) => q.type === "sleep")) continue;
        m.goToBed();
      }
      // the guard stands watch while the adviser sleeps
      if (team.due("guard", S.guardMinutes ?? 15)) {
        team.mark("guard");
        this.D.golems.muster().catch((error) =>
          log("scheduler", "town guard failed:", error.message));
      }
      return;
    }
    // the work that the night interrupted
    for (const member of online) member.resumeWork();

    // someone goes to a player who just came
    const greeter = host(online), guest = greeter && this.D.welcome.next();
    if (guest) {
      greeter.enqueueHuman({ type: "welcome", ...guest,
        requestedAt: Date.now() });
      log("scheduler", `${greeter.name} -> welcome ${guest.player}`);
    }

    // admin.json: one-off jobs queued by the operator, e.g. {"jobs":[{"npc":"Mistral","type":"makelabels"}]}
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
    // the mayor reviews hourly while someone plays, and every
    // reviewOfflineMinutes when nobody is online. It starts builds either
    // way; projects and machines one at a time (lib/approval.js).
    if (mayor && team.due("review", team.humans().length ? (S.reviewMinutes ?? 60) : (S.reviewOfflineMinutes ?? 180))) duties.push({ key: "review", who: mayor, paidOk: true, task: { type: "review" } });
    if (mayor && this.D.holidays.due()
      && team.due("holiday", S.holidayMinutes ?? 30)) {
      duties.push({ key: "holiday", who: mayor, paidOk: true,
        task: { type: "holiday" } });
    }
    if (team.due("lightningRods", S.lightningRodMinutes ?? 360)) {
      duties.push({ key: "lightningRods", task: { type: "lightningrods" } });
    }
    // at night one NPC hunts the hostile mobs inside the town with a sword (a bow for creepers)
    if (team.due("patrol", S.patrolMinutes ?? 10)) {
      const t = await this.D.dayTime();
      if (t !== null && t >= 13000 && t <= 23000) {
        duties.push({ key: "patrol", task: { type: "patrol" } });
      } else {
        team.mark("patrol");
      }
    }
    // villagers turned into witches by lightning: swap the witch for the villager again (no NPC needed, just commands)
    if (villagers && team.due("witchScan", S.witchScanMinutes ?? 2)) {
      team.mark("witchScan");
      villagers.scanWitches().then((back) => {
        for (const b of back) {
          team.addWork({ by: "town", type: "witch", label: `villager ${b.name} had been turned into a witch - brought back as ${b.profession} at ${b.at.x} ${b.at.y} ${b.at.z}; check the lightning rods`, status: "done" });
          rcon(`tellraw @a {"text":"Lightning turned ${b.name} into a witch - ${b.name} the ${b.profession} is back at work.","color":"green"}`).catch(() => {});
        }
      }).catch((e) => log("villagers", "witch scan failed:", e.message));
    }
    if (team.due("villagerCheck", S.villagerCheckMinutes)) {
      duties.push({ key: "villagerCheck", task: { type: "villagers" } });
    }
    if (reporter && team.humans().length && team.due("news", S.newsMinutes ?? 60)) duties.push({ key: "news", who: reporter, paidOk: true, task: { type: "news", text: "write" } });
    for (const f of behaviors.friendships) {
      const k = `friend:${f.a}:${f.b}`;
      if (!team.due(k, S.friendshipMinutes / 2)) continue;
      const aTurn = !team.schedule[`${k}:bturn`];
      duties.push({ key: k, who: team.get(aTurn ? f.a : f.b), task: { type: "kindness", friend: aTurn ? f.b : f.a }, after: () => { team.schedule[`${k}:bturn`] = aTurn; } });
    }
    if (team.due("farm", S.farmMinutes ?? 10)) duties.push({ key: "farm", prefer: "Mistral", task: { type: "farm" } });
    if (this.D.behaviors.restaurant
      && team.due("kitchen", S.restaurantMinutes ?? 45)) {
      duties.push({ key: "kitchen", task: { type: "kitchen" } });
    }
    // the mayor checks in on the restaurant roughly once a day as a standing exception to "paid NPCs only work when
    // asked" - but not every day: mark the day's check done either way (so it doesn't keep re-rolling every tick),
    // then only actually go some of the time (S.restaurantMayorChance, default 50/50) so it feels like a real routine
    // rather than a guaranteed daily task.
    if (this.D.behaviors.restaurant && mayor && team.due("kitchenMayor", S.restaurantMayorMinutes ?? 24 * 60)) {
      team.mark("kitchenMayor");
      if (Math.random() < (S.restaurantMayorChance ?? 0.5)) duties.push({ key: "kitchenMayor", who: mayor, paidOk: true, task: { type: "kitchen" } });
      else log("scheduler", `${mayor.name} skipped today's restaurant visit`);
    }
    if (team.due("garden", S.gardenMinutes)) duties.push({ key: "garden", prefer: "Mistral", task: { type: "garden" } });
    if (team.due("animals", S.animalCareMinutes)) duties.push({ key: "animals", prefer: "Mistral", task: { type: "animals" } });
    // patrol every pen in town (including buildings' own, like the restaurant's milk-bar cows and hatchery chickens)
    // for strays, on its own faster cadence - "the cows escaped again" should get fixed without a player asking.
    if (team.due("penPatrol", S.penPatrolMinutes ?? 15)) {
      duties.push({ key: "penPatrol", task: { type: "penpatrol" } });
    }
    if (team.due("remap", routes.hasGrid() ? S.remapHours * 60 : 10)) {
      duties.push({ key: "remap", task: { type: "remap" } });
    }
    if (team.due("maintenance", S.maintenanceMinutes ?? 60)) {
      duties.push({ key: "maintenance", task: { type: "maintenance" } });
    }
    if (team.due("carts", S.cartCleanupMinutes ?? 60)) {
      await this.D.carts.freeRiders().catch((error) =>
        log("scheduler", "freeing cart riders failed:", error.message));
      const stray = await this.D.carts.emptyCarts().catch(() => []);
      if (stray.length) duties.push({ key: "carts", task: { type: "carts" } });
      else team.mark("carts");
    }
    if (!this.D.labels.all().length && require("fs").existsSync(require("path").join(__dirname, "..", "doors.json")) && this.D.villagers.list().length && team.due("makelabels", 30)) {
      duties.push({ key: "makelabels", prefer: "Mistral", task: { type: "makelabels" } });
    }

    // the adviser, paid or not, advises the mayor every few hours
    const adv = behaviors.advice;
    if (adv && adv.enabled !== false && team.due("advice", (adv.everyHours ?? S.adviceHours ?? 6) * 60)) {
      const brain = team.get(adv.from);
      if (brain && free(brain)) duties.push({ key: "advice", who: brain, paidOk: true, task: { type: "advice" } });
    }
    const ruleDuty = this.ruleDuty(mayor);
    if (ruleDuty) duties.push(ruleDuty);
    const stockDuty = this.stockDuty(t);
    if (stockDuty) duties.push(stockDuty);
    // the mayor looks after the villagers and golems that are stuck
    if (dayPhase(t) === "day" && team.due("townLook", 4)) {
      team.mark("townLook");
      this.D.townAudit.look().catch((error) =>
        log("scheduler", "town look failed:", error.message));
    }
    if (mayor && dayPhase(t) === "day"
      && team.due("townAudit", S.townAuditMinutes ?? 15)) {
      duties.push({ key: "townAudit", who: mayor, paidOk: true,
        task: { type: "townaudit" } });
    }
    if (team.due("guard", S.guardMinutes ?? 15)) {
      const adviser = adv?.enabled !== false && team.get(adv?.from);
      if (adviser && free(adviser)) {
        duties.push({ key: "guard", who: adviser, paidOk: true,
          task: { type: "guard" } });
      }
    }
    // the adviser finds out why the NPCs get stuck at a spot; one it
    // cannot solve waits for the mayor's review
    if (this.D.pathFix?.next() && team.due("pathfix", S.pathFixMinutes ?? 20)) {
      const adviser = adv?.enabled !== false && team.get(adv?.from);
      if (adviser && free(adviser)) {
        duties.push({ key: "pathfix", who: adviser, paidOk: true,
          task: { type: "pathfix" } });
      }
    }
    this.dispatch(duties, () => online.filter(free), unpaid);

    // after walking over to someone off the paths, head back to the nearest path once they've moved on
    for (const m of online.filter(free)) {
      if (!m.offPathSince || Date.now() - m.offPathSince < 60000) continue;
      const me = m.bot.entity.position;
      const near = Object.values(team.snapshot.players).some((p) => Math.hypot(p.x - me.x, p.z - me.z) < 8);
      if (near) continue;
      m.offPathSince = null;
      m.enqueue({ type: "topath" });
    }
    this.callToMeals(t, online.filter(free));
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
      // random villager mentorship: ~25% chance an NPC replaces their agenda task to help a villager level up
      const underleveled = villagers.list().filter((v) => !v.isBaby && v.level && v.level < 5 && v.uuid && v.status === "ok");
      const someoneMentored = Date.now() - (team.schedule.lastMentor ?? 0) < 15 * 60000;
      if (underleveled.length && !someoneMentored && Math.random() < 0.25) {
        team.mark(key);
        team.schedule.lastMentor = Date.now();
        const target = underleveled[Math.floor(Math.random() * underleveled.length)];
        m.enqueue({ type: "mentor", villager: target.name, uuid: target.uuid, agenda: true });
        log("scheduler", `${m.name} -> mentoring ${target.name} to level up (skipping: ${slot.label})`);
        continue;
      }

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

  // Starts the duties: those that are somebody's (who; nobody when that NPC
  // is away or busy), then shares out the others among the unpaid NPCs.
  // free() returns the free NPCs, which are fewer after each start.
  dispatch(duties, free, unpaid) {
    const start = (duty, npc) => {
      this.D.team.mark(duty.key);
      duty.after?.();
      npc.enqueue({ ...duty.task, duty: true, dutyKey: duty.key });
      log("scheduler", `${npc.name} -> ${duty.key}`);
    };
    for (const duty of duties) {
      const { who } = duty;
      if (free().includes(who) && (unpaid(who) || duty.paidOk)) {
        start(duty, who);
      }
    }
    this.shareOut(duties.filter((duty) => !("who" in duty)),
      free().filter(unpaid), start);
  }

  // Returns where a duty is done ({ x, z }), or null when that is all over
  // the town or not known.
  placeOf(key) {
    const { behaviors, findPlace } = this.D;
    if (key === "farm") return findPlace("farm")?.[1] ?? null;
    if (key === "kitchen") return behaviors.restaurant.door;
    return ["animals", "penPatrol"].includes(key) ? behaviors.animalPens
      : null;
  }

  // Shares the duties out among the free NPCs so that all together walk
  // the least, they take turns, and one that has a favourite tends to get
  // it. A duty all over the town costs no walk: whose turn it is decides.
  // Calls start(duty, npc) for each.
  shareOut(duties, npcs, start) {
    const { schedule } = this.D.team;
    const names = [...this.D.team.members.keys()];
    const chosen = assign(duties.map(({ key, prefer }) => {
      const place = this.placeOf(key), last = schedule[`${key}:last`];
      // how many turns until it is an NPC's: less than a block for all
      const next = names.indexOf(last) + 1;
      const turns = (name) => (names.indexOf(name) - next + names.length)
        % names.length / names.length;
      return npcs.map(({ name, bot }) => {
        const { x, z } = bot.entity.position;
        return (place ? Math.hypot(place.x - x, place.z - z) : 0)
          + (prefer === name ? PREFERRED : last === name ? AGAIN : 0)
          + turns(name);
      });
    }));
    duties.forEach((duty, index) => {
      const npc = npcs[chosen[index]];
      if (!npc) return;
      schedule[`${duty.key}:last`] = npc.name;
      start(duty, npc);
    });
  }

  // Returns the duty to count the storehouse's supplies for the mayor, or
  // null when it is not day (time in ticks), not due, or there is no stock
  // keeper.
  stockDuty(time) {
    const { team, behaviors } = this.D;
    const who = team.get(behaviors.roles?.stockKeeper);
    return who && dayPhase(time) === "day"
      && team.due("stock", behaviors.schedules.stockMinutes)
      ? { key: "stock", who, task: { type: "keepstock" } } : null;
  }

  // Returns the duty that has the mayor look for better rules, or null
  // without a mayor or ruleIdeas.everyDays, or when it is not due.
  ruleDuty(mayor) {
    const { team, behaviors } = this.D;
    const { everyDays } = behaviors.ruleIdeas ?? {};
    return mayor && everyDays > 0 && team.due("ruleIdeas", everyDays * 24 * 60)
      ? { key: "ruleIdeas", who: mayor, paidOk: true,
        task: { type: "improverules" } } : null;
  }

  // Sends the NPCs to the meal of this time of the day (ticks; null when
  // unknown), each once.
  callToMeals(time, npcs) {
    const { team } = this.D, meal = mealAt(time);
    if (!meal) return;
    for (const npc of npcs) {
      const key = `meal:${meal.name}:${npc.name}`;
      if (!team.due(key, MEAL_MINUTES)) continue;
      team.mark(key);
      npc.enqueue({ type: "meal", text: meal.name, agenda: true });
    }
  }
}

module.exports = { Scheduler, machineCheckMinutes };
