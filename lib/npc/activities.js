// Subsystem module for NPC behaviors
const path = require("path");
const { Vec3 } = require("vec3");
const { goals } = require("mineflayer-pathfinder");
const { log, sleep, withTimeout, rcon, locate, chatLLM, webSearch, webFetch, readJSON, writeJSON } = require("../core");
const { viewOf, areaReport, dir } = require("../perception");
const crafting = require("../crafting");
const store = require("../storehouse");
const { getContext } = require("../context");

const DATA = (f) => path.join(__dirname, "..", "..", f);
const titleCase = (s) => String(s).replace(/\b[a-z]/g, (c) => c.toUpperCase());
const pretty = (s) => String(s ?? "").replace(/^minecraft:/, "").replace(/_/g, " ");
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// Dynamic proxy for context backward-compatibility
const D = new Proxy({}, {
  get: (_, prop) => {
    const c = getContext();
    return c ? c[prop] : undefined;
  },
  set: (_, prop, val) => {
    const c = getContext();
    if (c) c[prop] = val;
    return true;
  }
});


const activitiesMethods = {
  async emote(kind = "wave", player) {
    const bot = this.bot;
    if (player) {
      const who = await locate(player);
      // walk over for a nearby player; if they're far away (or sent us somewhere), do it right where we are
      if (who && flat(who, bot.entity.position) > 6 && flat(who, bot.entity.position) <= 24) await this.comeToPlayer(player);
      await this.faceName(player);
    }
    const k = String(kind).toLowerCase();
    const jump = async (n) => { for (let i = 0; i < n; i++) { bot.setControlState("jump", true); await sleep(250); bot.setControlState("jump", false); await sleep(450); } };
    const at = `execute at ${this.name} run`;
    if (/jump/.test(k)) await jump(3);
    else if (/wave|hi|hello/.test(k)) {
      for (let i = 0; i < 4; i++) { bot.swingArm(); await sleep(250); }
      await rcon(`${at} particle minecraft:heart ~ ~2.2 ~ 0.3 0.2 0.3 0 4`);
      if (/hi|hello/.test(k)) await this.say(`Hi${player ? ` ${player}` : ""}!`);
    } else if (/dance/.test(k)) {
      const yaw = bot.entity.yaw;
      for (let i = 0; i < 10; i++) {
        bot.setControlState("sneak", i % 2 === 0);
        await bot.look(yaw + (i % 2 ? 0.6 : -0.6), 0, true).catch(() => {});
        if (i % 3 === 0) { bot.setControlState("jump", true); await sleep(200); bot.setControlState("jump", false); }
        bot.swingArm();
        await sleep(300);
      }
      bot.setControlState("sneak", false);
      await rcon(`${at} particle minecraft:note ~ ~2.2 ~ 0.6 0.3 0.6 1 10`);
    } else if (/spin/.test(k)) {
      const yaw = bot.entity.yaw;
      for (let i = 1; i <= 16; i++) { await bot.look(yaw + (i * Math.PI) / 8, 0, true).catch(() => {}); await sleep(90); }
    } else if (/bow/.test(k)) {
      bot.setControlState("sneak", true);
      await bot.look(bot.entity.yaw, 1.2, true).catch(() => {});
      await sleep(1200);
      bot.setControlState("sneak", false);
      await bot.look(bot.entity.yaw, 0, true).catch(() => {});
    } else {
      // something funny: a spin, a hop, a sneeze of particles
      const yaw = bot.entity.yaw;
      for (let i = 1; i <= 8; i++) { await bot.look(yaw + (i * Math.PI) / 4, 0, true).catch(() => {}); await sleep(80); }
      await jump(2);
      bot.setControlState("sneak", true); await sleep(300); bot.setControlState("sneak", false);
      await rcon(`${at} particle minecraft:cloud ~ ~1.6 ~ 0.3 0.2 0.3 0.05 20`);
      await rcon(`${at} playsound minecraft:entity.villager.celebrate player @a ~ ~ ~ 1 1.6`);
    }
    if (player) await this.faceName(player);
  },

  // ================= seeing =================
  async lookAround(player, targetName) {
    const name = targetName && targetName !== "me" ? (D.team.get(targetName)?.name ?? targetName) : player;
    const who = await locate(name);
    if (!who) return this.say(`I can't see ${name} right now.`);
    const v = viewOf(D.team, name, who), a = areaReport(D.team, who, 12);
    let text;
    try {
      text = await chatLLM(this.cfg.llm,
        `You are ${this.name}. In at most 3 short sentences, plain text, tell ${player} what ${name === player ? "they are" : `${name} is`} looking at and give an honest opinion on whether the area looks nice and what could make it nicer.`,
        `${v.text}\n${a.text}`, { maxTokens: 300 });
    } catch { text = `${v.text}. ${a.text}`; }
    await this.say(text.replace(/^\s*ACTION:.*$/gim, "").trim());
    return "described the view";
  },
  async improve(player, aspect) {
    const who = await locate(player);
    if (!who) return this.say(`I can't find you, ${player}.`);
    const a = areaReport(D.team, who, 14);
    let ops = [];
    const s = String(aspect ?? "").toLowerCase();
    if (/lamp|lantern|post/.test(s)) ops.push("lamp_posts");
    if (/light|dark|bright/.test(s)) ops.push("lamp_posts", "lights");
    if (/flower|garden|plant|green/.test(s)) ops.push("flowers");
    if (/picture|painting|mural|art/.test(s)) ops.push("mural");
    if (!ops.length) {
      try {
        const raw = await chatLLM(this.cfg.llm,
          "Pick the improvements that would make this Minecraft area nicer. Reply with ONLY a JSON array using these names: lamp_posts (turn lanterns sitting on the ground into proper lamp posts), lights (light up dark spots), flowers (plant flowers on open grass), mural (paintings on a wall).",
          a.text, { maxTokens: 100 });
        ops = JSON.parse(raw.slice(raw.indexOf("["), raw.lastIndexOf("]") + 1));
      } catch { ops = a.groundLanterns.length ? ["lamp_posts"] : a.darkPct > 20 ? ["lights"] : ["flowers"]; }
    }
    ops = [...new Set(ops)].filter((o) => ["lamp_posts", "lights", "flowers", "mural"].includes(o));
    await this.say(`Here's my plan: ${ops.map(pretty).join(", ")}.`);
    await this.comeToPlayer(player);
    const done = [];
    if (ops.includes("lamp_posts")) done.push(`${await this.lampPosts(a.groundLanterns)} lamp posts`);
    if (ops.includes("lights")) { await this.lightUp(player); done.push("lanterns in dark corners"); }
    if (ops.includes("flowers")) { await this.plant(player, "flowers"); done.push("flowers"); }
    if (ops.includes("mural")) { await this.mural(player); done.push("a mural"); }
    return done.join(", ");
  },
  async lampPosts(lanterns) {
    this.beginJob("lamp posts");
    let n = 0;
    for (const l of lanterns.slice(0, 16)) {
      if (this.cancel) break;
      let { x, y, z } = l;
      // lanterns standing on a road get moved to the side of the road
      if (l.ground === "dirt_path") {
        const side = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => ({ x: x + dx, z: z + dz }))
          .find((c) => /^(grass_block|dirt|moss_block|polished_andesite)$/.test(D.team.blockAt(c.x, y - 1, c.z)?.name ?? "") && D.team.blockAt(c.x, y, c.z)?.name === "air");
        if (!side) continue;
        await this.place(x, y, z, "minecraft:air");
        x = side.x; z = side.z;
      }
      if (D.team.blockAt(x, y + 1, z)?.name !== "air" || D.team.blockAt(x, y + 2, z)?.name !== "air") continue;
      await this.walkRoute({ x: x + 0.5, y, z: z + 2.5 }, { noPaths: true });
      this.bot.swingArm();
      await this.place(x, y, z, "minecraft:spruce_fence");
      await this.place(x, y + 1, z, "minecraft:spruce_fence");
      await this.place(x, y + 2, z, "minecraft:lantern");
      n++;
      await sleep(200);
    }
    this.endJob();
    return n;
  },

  async ensurePet() {
    const pet = this.cfg.pet;
    if (!pet || !this.bot.entity) return;
    const tag = `pet_${this.name.toLowerCase()}`;
    const r = await rcon(`execute if entity @e[type=minecraft:${pet.type},tag=${tag}]`);
    if (r && /passed/i.test(r)) {
      const near = await rcon(`execute at ${this.name} if entity @e[type=minecraft:${pet.type},tag=${tag},distance=..32]`);
      if (!near || !/passed/i.test(near)) await rcon(`tp @e[type=minecraft:${pet.type},tag=${tag},limit=1] ${this.name}`);
      return;
    }
    const u = (await rcon(`data get entity ${this.name} UUID`))?.match(/\[I; [-\d, ]+\]/)?.[0];
    if (!u) return;
    await rcon(`execute at ${this.name} run summon minecraft:${pet.type} ~1 ~ ~1 {Owner:${u},CollarColor:${pet.collar ?? 14}b,CustomName:"${pet.name}",Tags:["${tag}","npc_pet"],PersistenceRequired:1b,Invulnerable:1b}`);
    log(this.name, `adopted ${pet.name} the ${pet.type}`);
  },
  async animalCare() {
    const pens = D.behaviors.animalPens;
    await this.walkRoute({ x: pens.x + 0.5, y: pens.y, z: pens.z + 0.5 }, { noPaths: true });
    const at = `execute positioned ${pens.x} ${pens.y} ${pens.z}`;
    const notes = [];
    for (const type of pens.types) {
      const r = await rcon(`${at} if entity @e[type=minecraft:${type},distance=..${pens.radius}]`);
      const count = Number(r?.match(/Count: (\d+)/)?.[1] ?? 0);
      if (count >= 2 && count < pens.maxPerType) {
        for (let i = 0; i < 2; i++) await rcon(`${at} run data merge entity @e[type=minecraft:${type},distance=..${pens.radius},limit=1,sort=random] {InLove:600}`);
        notes.push(`fed the ${type}s`);
      }
      this.bot.swingArm();
      await sleep(600);
      if (type === "cow" && count) notes.push(`${await store.deposit("minecraft:milk_bucket", Math.min(3, count))} milk`);
      if (type === "chicken" && count) notes.push(`${await store.deposit("minecraft:egg", Math.min(8, count))} eggs`);
      if (type === "sheep" && count) {
        const s = await rcon(`${at} run data merge entity @e[type=minecraft:sheep,distance=..${pens.radius},limit=1,sort=random,nbt={Sheared:0b}] {Sheared:1b}`);
        if (s && /Modified/i.test(s)) notes.push(`${await store.deposit("minecraft:white_wool", 2)} wool`);
      }
    }
    const tamed = await this.tameHorse();
    if (tamed) notes.push(tamed);
    await D.inventory.refresh();
    return notes.join(", ");
  },
  async tameHorse() {
    const sel = `@e[type=minecraft:horse,limit=1,sort=nearest,distance=..120,nbt={Tame:0b}]`;
    const p = await rcon(`execute at ${this.name} run data get entity ${sel} Pos`);
    const m = p?.match(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/);
    if (!m) return null;
    const hp = { x: +m[1], y: +m[2], z: +m[3] };
    await this.goTo(hp.x, hp.y, hp.z, 2, 40000);
    const u = (await rcon(`data get entity ${this.name} UUID`))?.match(/\[I; [-\d, ]+\]/)?.[0];
    const near = `@e[type=minecraft:horse,limit=1,sort=nearest,distance=..6,nbt={Tame:0b}]`;
    for (let i = 0; i < 4; i++) { this.bot.swingArm(); await sleep(400); }
    const r = await rcon(`execute at ${this.name} run data merge entity ${near} {Tame:1b,Owner:${u},Temper:100}`);
    if (!r || !/Modified/i.test(r)) return null;
    await rcon(`execute at ${this.name} run item replace entity ${near.replace("nbt={Tame:0b}", "nbt={Tame:1b}")} saddle with minecraft:saddle`);
    await rcon(`execute at ${this.name} run particle minecraft:heart ~ ~2 ~ 0.6 0.4 0.6 0 8`);
    const st = D.behaviors.stable;
    await rcon(`execute at ${this.name} run tp ${near.replace("nbt={Tame:0b}", "nbt={Tame:1b}")} ${st.x} ${st.y} ${st.z}`);
    return "tamed a wild horse and brought it to the stable";
  },
  async gardenCare() {
    const gardens = [...D.behaviors.gardens];
    for (const [n, h] of Object.entries(D.state.houses)) { const e = D.houseEntrance(h); gardens.push({ name: `${n}'s front garden`, x: e.x, y: e.y, z: e.z - 3, radius: 7 }); }
    const g = gardens.map((gd) => ({ gd, last: D.team.similarWork("garden", gd, gd.radius, 24 * 60) })).sort((a, b) => (a.last?.started ?? 0) - (b.last?.started ?? 0))[0].gd;
    await this.walkRoute({ x: g.x + 0.5, y: g.y, z: g.z + 0.5 });
    const FL = ["poppy", "dandelion", "blue_orchid", "allium", "azure_bluet", "red_tulip", "pink_tulip", "oxeye_daisy", "cornflower", "lily_of_the_valley"];
    this.beginJob(`garden at ${g.name}`);
    let planted = 0, existing = 0;
    for (let dx = -g.radius; dx <= g.radius; dx++) for (let dz = -g.radius; dz <= g.radius; dz++) {
      const f = D.team.blockAt(g.x + dx, g.y, g.z + dz);
      if (f && /(flower|tulip|daisy|orchid|allium|bluet|poppy|dandelion|cornflower|lily)/.test(f.name)) existing++;
    }
    const cap = Math.max(0, Math.floor((g.radius * g.radius) / 6) - existing);
    for (let i = 0; i < 80 && planted < Math.min(10, cap); i++) {
      const x = g.x + Math.floor((Math.random() * 2 - 1) * g.radius), z = g.z + Math.floor((Math.random() * 2 - 1) * g.radius);
      const ground = D.team.blockAt(x, g.y - 1, z), here = D.team.blockAt(x, g.y, z), above = D.team.blockAt(x, g.y + 1, z);
      if (ground?.name !== "grass_block" || here?.name !== "air" || above?.name !== "air") continue;
      if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([ax, az]) => D.team.blockAt(x + ax, g.y - 1, z + az)?.name === "dirt_path" && ax === 0 && az === 0)) continue;
      this.bot.swingArm();
      await this.place(x, g.y, z, `minecraft:${FL[Math.floor(Math.random() * FL.length)]}`);
      planted++;
      await sleep(250);
    }
    this.endJob();
    const honey = await store.collectHoney();
    return `planted ${planted} flowers at ${g.name}${honey ? `, collected ${honey} honey bottles` : ""}`;
  },
  async kindness(friendName) {
    const friend = D.team.get(friendName);
    if (!friend?.bot?.entity) return "friend away";
    const acts = D.behaviors.kindActs;
    const key = `kind:${this.name}->${friend.name}`;
    const act = acts[(D.team.schedule[key] = ((D.team.schedule[key] ?? -1) + 1)) % acts.length];
    const home = D.state.houses[friend.name];
    const e = home ? D.houseEntrance(home) : null;
    let did = "";
    if (act === "visit" || !e) {
      const who = await locate(friend.name);
      if (who) await this.walkRoute(this.frontOf(who), {});
      await this.faceName(friend.name);
      await this.emote("wave");
      did = "came to say hello";
    } else {
      await this.walkRoute({ x: e.x + 1.5, y: e.y, z: e.z + 0.5 });
      if (act === "treats") {
        const bx = e.x + 2, by = e.y, bz = e.z;
        await rcon(`fill ${bx} ${by} ${bz} ${bx} ${by} ${bz} minecraft:barrel[facing=up] replace minecraft:air`);
        const bread = await D.inventory.withdraw("bread", 4);
        const cookies = await D.inventory.withdraw("cookie", 6);
        if (bread.taken) await rcon(`item replace block ${bx} ${by} ${bz} container.${Math.floor(Math.random() * 27)} with minecraft:bread ${bread.taken}`);
        if (cookies.taken) await rcon(`item replace block ${bx} ${by} ${bz} container.${Math.floor(Math.random() * 27)} with minecraft:cookie ${cookies.taken}`);
        did = bread.taken || cookies.taken ? "left you some bread and cookies from the storehouse in your barrel" : "wanted to leave you treats but the storehouse is out of bread, so I'll bake some later";
      } else if (act === "flowers") {
        const FL = ["poppy", "cornflower", "allium", "pink_tulip", "azure_bluet"];
        let n = 0;
        for (let i = 0; i < 30 && n < 5; i++) {
          const x = e.x - 3 + Math.floor(Math.random() * 7), z = e.z - 4 + Math.floor(Math.random() * 3);
          if (D.team.blockAt(x, e.y - 1, z)?.name === "grass_block" && D.team.blockAt(x, e.y, z)?.name === "air") { await rcon(`setblock ${x} ${e.y} ${z} minecraft:${FL[n % FL.length]}`); n++; this.bot.swingArm(); await sleep(250); }
        }
        did = n ? `planted ${n} flowers by your door` : "tidied the garden by your door";
      } else if (act === "gift") {
        const gifts = D.behaviors.gifts;
        const g = gifts[Math.floor(Math.random() * gifts.length)];
        const got = await D.inventory.withdraw(g, 1);
        if (got.taken) { await rcon(`give ${friend.name} ${g} 1`); did = `brought you a ${pretty(g)} from the storehouse`; }
        else { did = "wrote you a little thank-you note"; }
      }
    }
    await this.say(`${friend.name}, I ${did}!`);
    try {
      const thanks = await chatLLM(friend.cfg.llm, `You are ${friend.name}, ${friend.cfg.personality}. Reply to your friend in ONE short cheerful sentence, plain text.`, `${this.name} says: I ${did}!`, { maxTokens: 80 });
      await sleep(1500);
      await friend.say(thanks.replace(/^\s*ACTION:.*$/gim, "").trim().slice(0, 200));
    } catch {}
    return `${act} for ${friend.name}: ${did}`;
  },

  // ================= town management =================
  async villagerRounds() {
    const t = await D.dayTime();
    const report = await D.villagers.check(this.name, t !== null && t > 1000 && t < 11000);
    const lab = await D.labels.rebuild();
    if (lab.rebuilt) report.problems.push(`rebuilt ${lab.rebuilt} broken door labels`);
    const worst = D.villagers.list().find((v) => v.status === "brought back to work" && v.jobSite);
    if (worst) await this.walkRoute({ x: worst.jobSite.x + 0.5, y: worst.jobSite.y, z: worst.jobSite.z + 2.5 }, { noPaths: true });
    const msg = `Town check: ${report.working} of ${report.total} villagers working` +
      (report.broughtBack ? `, walked ${report.broughtBack} back to their workstations` : "") +
      (report.jobsRestored ? `, gave ${report.jobsRestored} their jobs back` : "") +
      (report.newcomers ? `, welcomed ${report.newcomers} newcomers` : "") +
      (report.problems.length ? `. Needs attention: ${report.problems.slice(0, 3).join("; ")}` : "") + ".";
    if (D.team.humans().length) await this.say(msg);
    return msg;
  },
  async mayorReport() {
    const humans = D.team.humans();
    if (!humans.length) return "no one online";
    const prev = D.team.schedule.lastStock ?? {};
    const cur = (await D.inventory.refresh()).items;
    const keys = ["diamond", "emerald", "iron_ingot", "gold_ingot", "bread", "wheat", "honey_bottle", "milk_bucket", "oak_log", "bricks", "redstone"];
    const changes = keys.map((k) => ({ k, now: cur[k]?.count ?? 0, d: (cur[k]?.count ?? 0) - (prev[k] ?? 0) })).filter((c) => c.now || c.d);
    D.team.schedule.lastStock = Object.fromEntries(keys.map((k) => [k, cur[k]?.count ?? 0]));
    D.team.persist();
    const since = Date.now() - 30 * 60000;
    const work = D.team.work.entries.filter((w) => w.started >= since);
    const byType = {};
    for (const w of work) byType[w.type] = (byType[w.type] ?? 0) + 1;
    const vc = D.villagers.lastCheck();
    const facts = `Stock: ${changes.map((c) => `${c.k} ${c.now}${c.d ? ` (${c.d > 0 ? "+" : ""}${c.d})` : ""}`).join(", ")}. ` +
      `Work in the last 30 minutes: ${Object.entries(byType).map(([k, v]) => `${v} ${k}`).join(", ") || "quiet"}. ` +
      `Villagers: ${vc ? `${vc.working}/${vc.total} working at the last check${vc.problems?.length ? `, issues: ${vc.problems.slice(0, 2).join("; ")}` : ""}` : "not checked yet"}. ` +
      `Team: ${D.team.teamSummary("")}.`;
    let text;
    try {
      text = await chatLLM(this.cfg.llm,
        `You are ${this.name}, the mayor and financial advisor of the city. Write a status update for ${humans.join(" and ")} in at most 5 short sentences, plain text: how resources are doing (mention real numbers and changes), what the team got done, any problem, what the town is lacking to become a better town, and one concrete suggestion for what to build or do next.`,
        facts, { maxTokens: 350 });
    } catch { text = facts; }
    text = (text ?? "").replace(/^\s*ACTION:.*$/gim, "").trim();
    if (text.length < 20) text = facts;
    await this.say(`Mayor's report: ${text}`);
    return "status report delivered";
  },

  workshopFor(id, enchant) {
    const W = D.behaviors.workshop;
    if (enchant) return { pos: W.enchanting_table, kind: "enchanting table", sound: "minecraft:block.enchantment_table.use" };
    if (/netherite/.test(id)) return { pos: W.smithing_table, kind: "smithing table", sound: "minecraft:block.smithing_table.use" };
    if (/bread|cake|cookie|pie|stew|baked|cooked/.test(id)) {
      const home = D.state.houses[this.name]?.workshop;
      if (home?.furnace) return { pos: home.furnace, kind: "my kitchen furnace", sound: "minecraft:block.furnace.fire_crackle" };
      return { pos: W.furnace, kind: "the storehouse oven", sound: "minecraft:block.furnace.fire_crackle" };
    }
    const home = D.state.houses[this.name]?.workshop;
    const me = this.bot.entity.position;
    if (home?.table && flat({ x: home.table[0], z: home.table[2] }, me) < flat({ x: W.crafting_table[0], z: W.crafting_table[2] }, me)) {
      return { pos: home.table, kind: "my crafting table", sound: "minecraft:ui.stonecutter.take_result" };
    }
    return { pos: W.crafting_table, kind: "the storehouse workbench", sound: "minecraft:ui.stonecutter.take_result" };
  },
  async workAt(station, seconds = 5) {
    const [x, y, z] = station.pos;
    await this.walkRoute({ x: x + 0.5, y, z: z + 1.5 }, { noPaths: true });
    await this.bot.lookAt(new Vec3(x + 0.5, y + 0.5, z + 0.5), true).catch(() => {});
    const until = Date.now() + seconds * 1000;
    while (Date.now() < until && !this.cancel) {
      this.bot.swingArm();
      await rcon(`playsound ${station.sound} block @a ${x} ${y} ${z} 0.8 ${0.9 + Math.random() * 0.3}`);
      await rcon(`particle minecraft:crit ${x + 0.5} ${y + 1.1} ${z + 0.5} 0.3 0.1 0.3 0.05 4`);
      await sleep(700);
    }
  },
  async craft(t) {
    const reg = this.bot.registry.itemsByName;
    const text = `${t.text ?? ""} ${t.message ?? ""}`;
    const id = crafting.resolveItem(t.text || t.message, reg);
    if (!id) return this.say("What item should I make?");
    const enchWords = Object.keys(crafting.enchantSlot(id) ?? {}).filter((e) => new RegExp(e.replace(/_/g, "[ _]"), "i").test(text));
    const wantsEnchant = /enchant|maxed|best|op\b/i.test(text) || enchWords.length > 0;
    const named = text.match(/\b(?:named|called)\s+["']?([A-Za-z0-9 ']{2,24})["']?/i)?.[1]?.trim();
    const bring = /\b(bring|give|hand|deliver)\b.*\b(me|us)\b|\bto me\b/i.test(t.message ?? "");
    const recipe = crafting.RECIPES[id];
    await D.inventory.refresh();
    const needs = {};
    if (recipe) for (const [m, n] of Object.entries(recipe)) if (!m.startsWith("_")) needs[m] = n;
    if (wantsEnchant) needs.lapis_lazuli = (needs.lapis_lazuli ?? 0) + 3;
    const ready = !recipe && !wantsEnchant && D.inventory.count(id) > 0;
    const missing = Object.entries(needs).filter(([m, n]) => D.inventory.count(m) < n).map(([m, n]) => `${n - D.inventory.count(m)} ${pretty(m)}`);
    const essential = (D.behaviors.summonable?.items ?? []).includes(id);
    if (!ready && (!recipe || missing.length) && !t.confirmed && !essential && !t.fast) {
      this.pending ??= {};
      this.pending[t.player] = { task: t, at: Date.now() };
      await this.say(recipe
        ? `To make a ${pretty(id)}${wantsEnchant ? " (enchanted)" : ""} we're missing ${missing.join(", ")} in the storehouse. Should I summon the missing materials? Say yes or no.`
        : `A ${pretty(id)} can't be crafted and we don't have one in the storehouse. Should I summon one? Say yes or no.`);
      return "waiting for confirmation";
    }
    let spec = `minecraft:${id}`;
    if (ready) {
      const got = await D.inventory.withdraw(id, 1);
      if (!got.taken) return this.say("Someone just took the last one!");
      await this.say(`We already have a ${pretty(id)} in the storehouse - fetching it.`);
      await this.workAt({ pos: D.behaviors.workshop.crafting_table, kind: "storehouse", sound: "minecraft:block.chest.open" }, 2);
    } else {
      const station = this.workshopFor(id, false);
      await this.say(`Making a ${pretty(id)} at ${station.kind}${missing.length ? " (summoning what we were missing, as agreed)" : ""}.`);
      for (const [m, n] of Object.entries(needs)) {
        if (m === "lapis_lazuli" && wantsEnchant) continue;
        await D.inventory.withdraw(m, Math.min(n, D.inventory.count(m)));
      }
      if (!t.fast) await this.workAt(station, 5);
    }
    const comps = [];
    if (wantsEnchant) {
      const ench = crafting.chooseEnchantments(id, enchWords);
      if (Object.keys(ench).length) {
        const station = this.workshopFor(id, true);
        await this.workAt(station, 4);
        await D.inventory.withdraw("lapis_lazuli", Math.min(3, D.inventory.count("lapis_lazuli")));
        comps.push(`enchantments={${Object.entries(ench).map(([k, v]) => `${k}:${v}`).join(",")}}`);
      }
    }
    if (named) {
      await this.workAt({ pos: D.behaviors.workshop.anvil, kind: "anvil", sound: "minecraft:block.anvil.use" }, 2);
      comps.push(`custom_name="${named.replace(/"/g, "")}"`);
    }
    if (comps.length) spec += `[${comps.join(",")}]`;
    const makes = recipe?._makes ?? 1;
    let where;
    if (bring) {
      await this.comeToPlayer(t.player);
      await rcon(`give ${t.player} ${spec} ${makes}`);
      where = `brought it to ${t.player}`;
      await this.say(`Here's your ${named ? `"${named}" ` : ""}${pretty(id)}${comps.length ? " - freshly enchanted" : ""}!`);
    } else {
      const r = comps.length || makes === 1 ? await D.inventory.depositSpec(spec) : { category: store.categoryFor(id) };
      if (makes > 1) await store.deposit(`minecraft:${id}`, makes);
      where = `stored in the ${r?.category ?? "storehouse"} chest`;
      await this.say(`Your ${pretty(id)} is ready - I put it in the storehouse (${r?.category ?? "misc"} chest).`);
    }
    await D.inventory.refresh();
    return `${pretty(id)} ${where}`;
  },
  async bake() {
    const station = this.workshopFor("bread", false);
    await D.inventory.refresh();
    const wheat = D.inventory.count("wheat");
    if (wheat < 3) return "no wheat to bake with";
    const loaves = Math.min(4, Math.floor(wheat / 3));
    await D.inventory.withdraw("wheat", loaves * 3);
    await this.workAt(station, 6);
    await store.deposit("minecraft:bread", loaves);
    await D.inventory.refresh();
    return `baked ${loaves} bread`;
  },
  async ensureHomeWorkshop() {
    const home = D.state.houses[this.name];
    if (!home || home.workshop) return;
    const e = D.houseEntrance(home);
    // look inside the ground floor for spots against a wall, away from the doorway
    const spots = [];
    for (let x = home.x + 2; x <= home.x + 11; x++) for (let z = home.z + 3; z <= home.z + 11; z++) {
      const here = D.team.blockAt(x, home.y + 1, z), below = D.team.blockAt(x, home.y, z), above = D.team.blockAt(x, home.y + 2, z);
      if (!here || here.name !== "air" || !below || below.boundingBox !== "block" || above?.name !== "air") continue;
      if (Math.abs(x - e.x) <= 1 && z <= home.z + 3) continue;
      const walls = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([dx, dz]) => D.team.blockAt(x + dx, home.y + 1, z + dz)?.boundingBox === "block").length;
      if (walls === 1) spots.push([x, home.y + 1, z]);
    }
    if (spots.length < 3) { log(this.name, "no room for a home workshop yet"); return; }
    const pick = [spots[0], spots[Math.floor(spots.length / 2)], spots[spots.length - 1]];
    await rcon(`setblock ${pick[0].join(" ")} minecraft:crafting_table`);
    await rcon(`setblock ${pick[1].join(" ")} minecraft:furnace[lit=false]`);
    await rcon(`setblock ${pick[2].join(" ")} minecraft:chest`);
    const kit = ["minecraft:stick 16", "minecraft:string 8", "minecraft:oak_planks 32", "minecraft:iron_ingot 8", "minecraft:wheat 18", "minecraft:coal 12", "minecraft:sugar 6", "minecraft:egg 6"];
    for (let i = 0; i < kit.length; i++) await rcon(`item replace block ${pick[2].join(" ")} container.${i} with ${kit[i]}`);
    home.workshop = { table: pick[0], furnace: pick[1], chest: pick[2] };
    D.saveState();
    log(this.name, "set up a home workshop", JSON.stringify(home.workshop));
  },

  async sleepAtHome() {
    const home = D.state.houses[this.name];
    if (!home) return;
    const e = D.houseEntrance(home);
    await this.walkRoute({ x: e.x + 0.5, y: e.y, z: e.z + 0.5 }, { noPaths: true });
    await this.settle();
    D.beds.learn(this.bot, 24);
    D.beds.syncVillagers(D.villagers.list());
    let bed = null;
    for (let tries = 0; tries < 6 && !bed; tries++) {
      const mine = D.beds.forNpc(this.name, e);
      if (!mine) break;
      const b = this.bot.blockAt(new Vec3(mine.x, mine.y, mine.z));
      if (b && b.name.endsWith("_bed")) bed = b;
      else { delete D.beds.reg.beds[`${mine.x},${mine.y},${mine.z}`]; D.beds.save(); }
    }
    if (!bed) {
      // no free bed anywhere near home: only now do we make a new one
      bed = await this.placeOwnBed();
      if (!bed) { log(this.name, "no bed and no room for a new one near home"); return; }
    }
    await this.goTo(bed.position.x, bed.position.y, bed.position.z, 2, 20000);
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await withTimeout(this.bot.sleep(bed), 10000);
        this.sleepingNow = true;
        break;
      } catch (err) {
        log(this.name, "sleep failed:", err.message);
        if (/occupied/i.test(err.message)) {
          // Check if a villager is occupying our bed: wake and displace them!
          const occ = await rcon(`execute at ${this.name} if entity @e[type=minecraft:villager,distance=..3.2]`);
          if (occ && /passed/i.test(occ)) {
            log(this.name, "a villager was occupying my bed - displacing villager");
            await rcon(`execute positioned ${bed.position.x} ${bed.position.y} ${bed.position.z} run data remove entity @e[type=minecraft:villager,distance=..2.8,limit=1] Brain.memories."minecraft:home"`);
            await rcon(`execute positioned ${bed.position.x} ${bed.position.y} ${bed.position.z} run tp @e[type=minecraft:villager,distance=..2.8,limit=1] ~1 ~ ~1`);
            await sleep(1000);
            continue; // retry getting into our bed!
          }
          // someone else (e.g. human) sleeps here: mark it theirs, try another free bed first
          const taken = D.beds.at(bed.position);
          if (taken && taken.owner?.name === this.name) { taken.owner = { kind: "other", name: "someone" }; D.beds.save(); }
          const other = D.beds.forNpc(this.name, e);
          const ob = other ? this.bot.blockAt(new Vec3(other.x, other.y, other.z)) : null;
          if (ob && ob.name.endsWith("_bed")) { bed = ob; await this.goTo(ob.position.x, ob.position.y, ob.position.z, 2, 20000); continue; }
          const me = this.bot.entity.position.floored();
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [0, 2]]) {
            const a = D.team.blockAt(me.x + dx, me.y, me.z + dz), b = D.team.blockAt(me.x + dx, me.y, me.z + dz + 1), below = D.team.blockAt(me.x + dx, me.y - 1, me.z + dz);
            if (a?.name === "air" && b?.name === "air" && below?.boundingBox === "block") {
              await rcon(`setblock ${me.x + dx} ${me.y} ${me.z + dz} minecraft:${this.cfg.color === "green" ? "lime" : this.cfg.color === "aqua" ? "light_blue" : "purple"}_bed[facing=south,part=foot]`);
              await rcon(`setblock ${me.x + dx} ${me.y} ${me.z + dz + 1} minecraft:${this.cfg.color === "green" ? "lime" : this.cfg.color === "aqua" ? "light_blue" : "purple"}_bed[facing=south,part=head]`);
              await sleep(500);
              const mine = this.bot.blockAt(new Vec3(me.x + dx, me.y, me.z + dz + 1));
              if (mine) { try { await withTimeout(this.bot.sleep(mine), 8000); this.sleepingNow = true; } catch {} }
              break;
            }
          }
          if (this.sleepingNow) break;
        }
        if (/monster/i.test(err.message)) await rcon(`execute at ${this.name} run kill @e[type=#minecraft:undead,distance=..16]`).then(() => rcon(`execute at ${this.name} run kill @e[type=minecraft:creeper,distance=..16]`)).then(() => rcon(`execute at ${this.name} run kill @e[type=minecraft:spider,distance=..16]`));
        await sleep(3000);
      }
    }
    if (!this.sleepingNow) return "couldn't get into bed";
    try {
      while (!this.cancel) {
        await sleep(5000);
        const tt = await D.dayTime();
        if (tt === null || tt < 12500 || tt > 23460) break;
      }
    } finally {
      this.sleepingNow = false;
      try { await this.bot.wake(); } catch {}
    }
    return "slept through the night";
  },
  hostTick() {},
  async idleTick() {},

  async giveFromStore(t) {
    const parts = String(t.text ?? "").toLowerCase().replace(/minecraft:/g, "").split(/\s+/).filter(Boolean);
    let count = 1;
    const num = parts.findIndex((p) => /^\d+$/.test(p));
    if (num >= 0) { count = Math.min(576, Math.max(1, Number(parts[num]))); parts.splice(num, 1); }
    const id = crafting.resolveItem(parts.join(" "), this.bot.registry.itemsByName);
    if (!id) return this.say(`I don't know an item called "${t.text}".`);
    await D.inventory.refresh();
    const have = D.inventory.count(id);
    const essential = (D.behaviors.summonable?.items ?? []).includes(id);
    if (have < count && !essential && !t.confirmed && !t.fast) {
      this.pending ??= {};
      this.pending[t.player] = { task: t, at: Date.now() };
      return this.say(`We only have ${have} ${pretty(id)} in the storehouse${crafting.RECIPES[id] ? ` - I could craft more, just ask me to make it` : ""}. Should I summon the other ${count - have}? Say yes or no.`);
    }
    const got = have ? await D.inventory.withdraw(id, Math.min(have, count)) : { taken: 0 };
    if (got.taken) await this.workAt({ pos: D.behaviors.workshop.crafting_table, kind: "storehouse", sound: "minecraft:block.chest.open" }, 1);
    await this.comeToPlayer(t.player);
    this.bot.swingArm();
    const r = await rcon(`give ${t.player} minecraft:${id} ${count}`);
    await D.inventory.refresh();
    await this.say(r && /gave|given/i.test(r) ? `Here you go, ${count} ${pretty(id)}${got.taken < count ? ` (${got.taken} from the storehouse, the rest summoned)` : " from the storehouse"}!` : "Hmm, I couldn't hand that over.");
    return `gave ${count} ${id}`;
  },

  // ================= farm chores on request =================
  async harvestCrop(what) {
    const map = { carrot: "carrots", carrots: "carrots", potato: "potatoes", potatoes: "potatoes", wheat: "wheat", beetroot: "beetroots", beetroots: "beetroots" };
    const want = map[String(what ?? "").toLowerCase()] ?? null;
    const ages = { wheat: 7, carrots: 7, potatoes: 7, beetroots: 3 };
    const types = want ? [want] : Object.keys(ages);
    const farm = D.findPlace("farm")?.[1];
    if (farm) await this.walkRoute({ x: farm.x + 0.5, y: farm.y, z: farm.z + 0.5 }, { noPaths: true });
    await this.settle();
    const bot = this.bot;
    const ids = types.map((n) => bot.registry.blocksByName[n]?.id).filter((id) => id !== undefined);
    const spots = bot.findBlocks({ matching: ids, maxDistance: 48, count: 64, useExtraInfo: (b) => b.getProperties().age === ages[b.name] });
    if (!spots.length) return this.say(`No ${want ?? "crops"} are ripe yet - I'll check again later.`).then(() => "nothing ripe");
    const crops = store.chestFor("Crops & Seeds");
    await this.hold("iron_hoe");
    let n = 0;
    for (const p of spots) {
      if (this.cancel) break;
      const b = bot.blockAt(p);
      if (!b || b.getProperties().age !== ages[b.name]) continue;
      await this.goTo(p.x, p.y, p.z, 2, 15000);
      await bot.lookAt(p.offset(0.5, 0.5, 0.5), true).catch(() => {});
      bot.swingArm();
      await rcon(`loot insert ${crops[0]} ${crops[1]} ${crops[2]} mine ${p.x} ${p.y} ${p.z} minecraft:iron_hoe`);
      await rcon(`setblock ${p.x} ${p.y} ${p.z} minecraft:${b.name}[age=0]`);
      await rcon(`playsound minecraft:block.crop.break block @a ${p.x} ${p.y} ${p.z} 0.8 1`);
      n++;
      await sleep(250);
    }
    await this.hold("air");
    await D.inventory.refresh();
    await this.say(`Harvested and replanted ${n} ${want ?? "crops"} - the harvest is in the City Storehouse.`);
    return `harvested ${n} ${want ?? "crops"}`;
  },
  async feedAnimals(what) {
    const pens = D.behaviors.animalPens;
    const w = String(what ?? "").toLowerCase().replace(/s$/, "").replace(/^sheep$/, "sheep");
    const types = w === "animal" || !w ? pens.types : [w === "chicken" ? "chicken" : w];
    await this.walkRoute({ x: pens.x + 0.5, y: pens.y, z: pens.z + 0.5 }, { noPaths: true });
    const at = `execute positioned ${pens.x} ${pens.y} ${pens.z}`;
    const food = { cow: "wheat", sheep: "wheat", pig: "carrot", chicken: "wheat_seeds", horse: "golden_carrot" };
    const out = [];
    for (const type of types) {
      const r = await rcon(`${at} if entity @e[type=minecraft:${type},distance=..${pens.radius + 6}]`);
      const count = Number(r?.match(/Count: (\d+)/)?.[1] ?? 0);
      if (!count) { out.push(`no ${type}s in the pens`); continue; }
      const feedN = Math.min(count, 4);
      const got = await D.inventory.withdraw(food[type] ?? "wheat", feedN);
      for (let i = 0; i < Math.min(feedN, got.taken || feedN); i++) {
        this.bot.swingArm();
        await rcon(`${at} run data merge entity @e[type=minecraft:${type},distance=..${pens.radius + 6},limit=1,sort=random] {InLove:600}`);
        await sleep(300);
      }
      await rcon(`${at} run particle minecraft:heart ~ ~1 ~ 3 1 3 0 12`);
      out.push(`fed ${feedN} ${type}s ${got.taken ? `(used ${got.taken} ${pretty(food[type])} from the storehouse)` : ""}`.trim());
    }
    await this.say(`${out.join(", ")}!`);
    return out.join(", ");
  },
  async collectProduce(what) {
    const pens = D.behaviors.animalPens;
    const w = String(what ?? "").toLowerCase();
    const at = `execute positioned ${pens.x} ${pens.y} ${pens.z}`;
    if (/honey/.test(w)) {
      await this.gotoPlace("storehouse apiary");
      const n = await store.collectHoney();
      await this.say(n ? `Collected ${n} honey bottles into the storehouse.` : "The beehives aren't full yet - the bees need more time.");
      return `${n} honey`;
    }
    await this.walkRoute({ x: pens.x + 0.5, y: pens.y, z: pens.z + 0.5 }, { noPaths: true });
    let n = 0;
    if (/wool/.test(w)) {
      await this.hold("shears");
      for (let i = 0; i < 6; i++) {
        const r = await rcon(`${at} run data merge entity @e[type=minecraft:sheep,distance=..${pens.radius + 6},limit=1,sort=random,nbt={Sheared:0b}] {Sheared:1b}`);
        if (!r || !/Modified/i.test(r)) break;
        this.bot.swingArm();
        await rcon(`playsound minecraft:entity.sheep.shear neutral @a ${pens.x} ${pens.y} ${pens.z} 1 1`);
        n += await store.deposit("minecraft:white_wool", 2);
        await sleep(400);
      }
      await this.say(n ? `Sheared the sheep - ${n} wool is in the storehouse.` : "All the sheep are already sheared; their wool needs to grow back.");
    } else if (/milk/.test(w)) {
      const cows = Number((await rcon(`${at} if entity @e[type=minecraft:cow,distance=..${pens.radius + 6}]`))?.match(/Count: (\d+)/)?.[1] ?? 0);
      const buckets = await D.inventory.withdraw("bucket", Math.min(3, cows));
      await this.hold("bucket");
      for (let i = 0; i < buckets.taken; i++) { this.bot.swingArm(); await rcon(`playsound minecraft:entity.cow.milk neutral @a ${pens.x} ${pens.y} ${pens.z} 1 1`); n += await store.deposit("minecraft:milk_bucket", 1); await sleep(400); }
      await this.say(n ? `Milked the cows - ${n} buckets of milk are in the storehouse.` : cows ? "We need empty buckets in the storehouse to milk the cows." : "There are no cows in the pens.");
    } else if (/egg/.test(w)) {
      const chickens = Number((await rcon(`${at} if entity @e[type=minecraft:chicken,distance=..${pens.radius + 6}]`))?.match(/Count: (\d+)/)?.[1] ?? 0);
      await rcon(`${at} run kill @e[type=minecraft:item,distance=..${pens.radius + 6},nbt={Item:{id:"minecraft:egg"}}]`);
      n = chickens ? await store.deposit("minecraft:egg", Math.min(12, chickens * 2)) : 0;
      this.bot.swingArm();
      await this.say(n ? `Gathered ${n} eggs into the storehouse.` : "There are no chickens in the pens.");
    }
    await D.inventory.refresh();
    return `${n} ${w}`;
  },

  // ================= renaming structures and rooms =================
  async renameThing(text) {
    const m = String(text ?? "").match(/^(?:the\s+)?(.+?)\s+(?:to|as|into)\s+["']?(.+?)["']?\s*$/i);
    if (!m) return this.say('Tell me like this: "rename the Titanic to Elliott Titanic".');
    const [, oldName, newName] = m;
    const newKey = newName.toLowerCase().replace(/[^a-z0-9 '&-]/g, "").trim();
    // a room / area inside a building?
    const area = this.resolveArea(oldName);
    const areas = D.areas();
    if (area && area.areaKey !== "entrance" && !D.findPlace(oldName)?.[0]?.includes(oldName.toLowerCase())) {
      const loc = areas[area.loc];
      loc.areas[newKey] = { ...loc.areas[area.areaKey], formerly: area.areaKey };
      delete loc.areas[area.areaKey];
      D.saveAreas();
      await this.say(`Done - the ${area.areaKey} of the ${area.loc} is now called "${newName}". Everyone on the team knows.`);
      return `renamed ${area.loc} ${area.areaKey} to ${newKey}`;
    }
    const hit = D.findPlace(oldName);
    if (!hit) return this.say(`I can't find anything called "${oldName}".`);
    const [oldKey, val] = hit;
    D.places[newKey] = { ...val, aliases: [...new Set([...(val.aliases ?? []), oldKey])], desc: `${newName} (formerly ${oldKey})`, renamedAt: new Date().toISOString() };
    if (D.places[oldKey]) delete D.places[oldKey];
    D.savePlaces();
    if (areas[oldKey]) { areas[newKey] = { ...areas[oldKey], aliases: [...(areas[oldKey].aliases ?? []), oldKey] }; delete areas[oldKey]; D.saveAreas(); }
    const i = D.behaviors.mainPlaces.indexOf(oldKey);
    if (i >= 0) { D.behaviors.mainPlaces[i] = newKey; D.saveBehaviors(); }
    const signs = await D.labels.rename(oldKey, newKey, newName);
    D.team.addWork({ by: this.name, type: "rename", label: `renamed ${oldKey} to ${newName}`, status: "done", x: val.x, z: val.z });
    await this.say(`Done - "${oldKey}" is now "${newName}"${signs ? ` and I updated ${signs} door label${signs > 1 ? "s" : ""}` : ""}. The whole team's map is updated.`);
    return `renamed ${oldKey} to ${newName}`;
  },

  async maintenance(t = {}) {
    const paths = readJSON(DATA("paths.json"), { cells: [] }).cells;
    const doors = readJSON(DATA("doors.json"), { doors: [] }).doors;
    const fixed = [];
    let fp = 0, fd = 0;
    for (const [x, y, z] of paths) {
      const b = D.team.blockAt(x, y, z);
      if (!b || b.name === "dirt_path") continue;
      if (!/^(air|grass_block|dirt|coarse_dirt|farmland|water|short_grass|mud|rooted_dirt)$/.test(b.name)) continue;
      const above = D.team.blockAt(x, y + 1, z);
      if (above && !/^(air|light|short_grass|tall_grass)$/.test(above.name)) continue;
      const below = D.team.blockAt(x, y - 1, z);
      if (below && /^(air|water)$/.test(below.name)) await rcon(`setblock ${x} ${y - 1} ${z} minecraft:dirt`);
      await rcon(`setblock ${x} ${y} ${z} minecraft:dirt_path`);
      fp++; fixed.push({ x, y, z });
    }
    const broken = doors.filter((d) => { const lo = D.team.blockAt(d.x, d.y, d.z), up = D.team.blockAt(d.x, d.y + 1, d.z); return lo?.name === "air" && up?.name === "air"; });
    if (broken.length) {
      const r = await this.carpentry(broken, t);
      if (r.waiting) return "waiting for confirmation";
      fd = r.fixed;
    }
    for (const post of D.works.posts.posts) await rcon(`fill ${post.x} ${post.y} ${post.z} ${post.x} ${post.y + 2} ${post.z} minecraft:dark_oak_log replace minecraft:air`);
    const lab = await D.labels.rebuild();
    const cleared = await this.clearDoorways();
    if (cleared) fixed.push(...[]);
    if (fixed.length && !t.fast) {
      await this.walkRoute({ x: fixed[0].x + 0.5, y: fixed[0].y + 1, z: fixed[0].z + 0.5 }, { noPaths: true }).catch(() => {});
      await this.hold("iron_shovel");
      for (let i = 0; i < 3; i++) { this.bot.swingArm(); await sleep(300); }
      await this.hold("air");
    }
    const msg = `Repairs: ${fp} path blocks, ${fd} doors and ${lab.rebuilt} door labels restored (checked ${paths.length} path blocks, ${doors.length} doors, ${lab.checked} labels).`;
    if ((fp || fd || lab.rebuilt || t.player) && D.team.humans().length) await this.say(msg);
    return msg;
  },
  // Nothing may hang in or stand in front of a doorway: paintings, frames and pots get removed.
  async clearDoorways() {
    const doors = readJSON(DATA("doors.json"), { doors: [] }).doors;
    const DIRS = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
    let n = 0;
    for (const d of doors) {
      for (const type of ["painting", "item_frame", "glow_item_frame"]) {
        const r = await rcon(`kill @e[type=minecraft:${type},x=${d.x + 0.5},y=${d.y + 0.5},z=${d.z + 0.5},distance=..1.8]`);
        const k = Number(r?.match(/Killed (\d+)/)?.[1] ?? (/Killed/.test(r ?? "") ? 1 : 0));
        n += k;
      }
      const [dx, dz] = DIRS[d.facing] ?? [0, 0];
      for (const s of [-1, 1]) for (const dy of [0, 1]) {
        const x = d.x + dx * s, y = d.y + dy, z = d.z + dz * s;
        const b = D.team.blockAt(x, y, z);
        if (b && /^(potted_|flower_pot$|lantern$|.*_carpet$)/.test(b.name) && !(b.name === "lantern" && b.getProperties().hanging)) { await rcon(`setblock ${x} ${y} ${z} minecraft:air`); n++; }
      }
    }
    await rcon("kill @e[type=minecraft:item,nbt={Item:{id:\"minecraft:painting\"}}]");
    return n;
  },
  // Door labels for a set of doors (grouped per structure). opts.place/opts.title name them after a given place.
  doorLabels(doors, opts = {}) {
    // market stalls keep their own catchy signs, so doors are never named after them
    const all = Object.entries(D.allPlaces()).filter(([, v]) => v.source !== "sign" && v.kind !== "market stall");
    const claimed = new Set();
    const villagers = D.villagers.list();
    const DIRS = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
    const roofed = (x, y, z) => { for (let dy = 2; dy <= 7; dy++) { const a = D.team.blockAt(x, y + dy, z); if (a && !/^(air|light)$/.test(a.name)) return true; } return false; };
    const groups = [];
    for (const d of doors) {
      const g = groups.find((gr) => gr.some((o) => o.y === d.y && Math.abs(o.x - d.x) + Math.abs(o.z - d.z) <= 2));
      if (g) g.push(d); else groups.push([d]);
    }
    const labels = [];
    for (const g of groups) {
      const d = g[0];
      // outside = the side of the door (along its axis) whose ceiling is highest (eaves are higher than room ceilings)
      const axis = /north|south/.test(d.facing) ? ["north", "south"] : ["east", "west"];
      const ceilingAt = (x, y, z) => { for (let dy = 2; dy <= 10; dy++) { const a = D.team.blockAt(x, y + dy, z); if (a && !/^(air|light|lantern|iron_chain|chain)$/.test(a.name)) return dy; } return 99; };
      const sides = axis.map((name) => {
        const [dx, dz] = DIRS[name];
        const feet = D.team.blockAt(d.x + dx, d.y, d.z + dz);
        return { name, open: !!feet && /^(air|light|short_grass|tall_grass|.*_carpet|.*flower.*|poppy|dandelion)$/.test(feet.name), ceil: ceilingAt(d.x + dx, d.y, d.z + dz) };
      }).filter((s) => s.open).sort((a, b) => b.ceil - a.ceil);
      if (!sides.length) continue;
      if (sides.length === 2 && sides.every((s) => s.ceil <= 5)) continue;   // a door between two rooms, not an entrance
      const out = sides[0].name;
      const [dx, dz] = DIRS[out];
      // the villager whose bed is closest to this door (each villager names one house only)
      // houses that belong to a human (e.g. Abe's House) keep their owner's name, whoever else lives there
      const owned = (D.behaviors.houseOwners ?? []).find((o) => g.some((dd) => Math.abs(dd.x - o.door[0]) + Math.abs(dd.z - o.door[2]) <= 1 && Math.abs(dd.y - o.door[1]) <= 1));
      const home = owned ? null : villagers.filter((v) => v.home && !claimed.has(v.uuid) && Math.abs(v.home.y - d.y) <= 4)
        .map((v) => [v, Math.abs(v.home.x - d.x) + Math.abs(v.home.z - d.z)]).filter((e) => e[1] <= 10).sort((a, b) => a[1] - b[1])[0]?.[0];
      if (home) claimed.add(home.uuid);
      let title, subtitle = "", place;
      if (opts.place) { place = opts.place; title = opts.title ?? (D.behaviors.labelTitles ?? {})[opts.place] ?? titleCase(opts.place); }
      else if (owned) { title = owned.title; subtitle = owned.subtitle ?? ""; place = owned.place; }
      else if (home) { title = `${home.name}'s House`; subtitle = titleCase(home.profession); place = `${home.name.toLowerCase()} house`; }
      else {
        const near = all.map(([k, v]) => [k, v, Math.abs(v.x - d.x) + Math.abs(v.z - d.z)]).filter((e) => e[2] <= 20).sort((a, b) => a[2] - b[2])[0];
        if (!near) continue;
        place = near[0];
        const owner = place.match(/^([a-z]+) house$/);
        const titles = D.behaviors.labelTitles ?? {};
        title = titles[place] ?? (owner ? `${titleCase(owner[1])}'s House` : titleCase(place));
      }
      // sign above the door on the outside wall, or a post sign beside it
      const sx = d.x + dx, sy = d.y + 2, sz = d.z + dz;
      const wall = D.team.blockAt(d.x, d.y + 2, d.z), spot = D.team.blockAt(sx, sy, sz);
      let label;
      if (wall?.boundingBox === "block" && spot?.name === "air") label = { kind: "wall", facing: out, x: sx, y: sy, z: sz };
      else {
        const px = d.x + dx * 2 + dz, pz = d.z + dz * 2 + dx;
        const ground = D.team.blockAt(px, d.y - 1, pz), f = D.team.blockAt(px, d.y, pz), f2 = D.team.blockAt(px, d.y + 1, pz);
        if (!(ground?.boundingBox === "block" && f?.name === "air" && f2?.name === "air")) continue;
        label = { kind: "standing", post: true, rotation: { south: 0, west: 4, north: 8, east: 12 }[out], x: px, y: d.y + 1, z: pz };
      }
      labels.push({ ...label, place, title, subtitle, door: [d.x, d.y, d.z], out });
    }
    // several doors on one structure: name each entrance by its side
    const byPlace = {};
    for (const l of labels) (byPlace[l.place] ??= []).push(l);
    for (const list of Object.values(byPlace)) if (list.length > 1 && !list[0].title.endsWith("House")) for (const l of list) l.subtitle = `${titleCase(l.out)} Entrance`;
    return labels.map((l) => ({ ...l, group: "door" }));
  },
  async labelsForDoors(doors, opts) { return this.doorLabels(doors, opts); },
  async makeLabels() {
    const doors = readJSON(DATA("doors.json"), { doors: [] }).doors;
    const labels = this.doorLabels(doors);
    // entrances without doors (and drop door labels that would sit right next to one)
    for (const extra of D.behaviors.extraLabels ?? []) {
      for (let i = labels.length - 1; i >= 0; i--) if (Math.abs(labels[i].x - extra.x) + Math.abs(labels[i].z - extra.z) <= 4) labels.splice(i, 1);
      labels.push(extra);
    }
    // street signs and direction signposts are kept (they are managed by the city works)
    const other = D.labels.data.labels.filter((l) => l.group === "street" || l.group === "signpost");
    D.labels.data.labels = [...labels, ...other];
    D.labels.save();
    // old signs next to a labelled door that don't follow the town style get replaced (market stalls and station platforms keep theirs)
    const keep = new Set(D.labels.data.labels.map((l) => `${l.x},${l.y},${l.z}`));
    const stalls = Object.values(D.allPlaces()).filter((p) => p.kind === "market stall");
    let removed = 0;
    for (const l of labels) {
      for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) for (let dy = -3; dy <= 3; dy++) {
        const x = l.x + dx, y = l.y + dy, z = l.z + dz;
        if (keep.has(`${x},${y},${z}`)) continue;
        const b = D.team.blockAt(x, y, z);
        if (!b || !/_sign$/.test(b.name)) continue;
        if (y >= 73 && /station/.test(l.place)) continue;
        if (stalls.some((s) => Math.abs(s.x - x) <= 3 && Math.abs(s.z - z) <= 3)) continue;
        await rcon(`setblock ${x} ${y} ${z} minecraft:air`);
        removed++;
      }
    }
    const cleared = await this.clearDoorways();
    const r = await D.labels.rebuild();
    await this.say(`Put up ${labels.length} door labels in the town style (${r.rebuilt} new signs, ${removed} old mismatched signs replaced, ${cleared} things cleared out of doorways).`);
    return `${labels.length} labels`;
  },

  async pathTask(t) {
    const msg = `${t.message ?? ""}`.toLowerCase();
    const player = t.player && !D.team.get(t.player)?.bot ? t.player : null;
    const who = player ? await locate(player) : null;
    const placeAt = (q) => {
      const area = this.resolveArea(q);
      if (area) return { ...area.target, name: `${area.loc} ${area.areaKey}` };
      const hit = D.findPlace(q);
      if (hit) return { ...hit[1], name: hit[0] };
      return null;
    };
    let from = null, to = null, straight = null, label;
    const fm = msg.match(/\bfrom (?:the )?(.+?) to (?:the )?(.+?)(?:[.!?,]| and |$)/), tm = msg.match(/\bto (?:the )?(.+?)(?:[.!?,]| and |$)/);
    if (/\b(in front of me|ahead of me|where i('m| am) (looking|facing)|straight ahead)\b/.test(msg) && who) {
      // straight ahead of the player until it meets an existing path (Minecraft yaw: 0 = south, 90 = west)
      const dirs = [[0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1]];
      const [dx, dz] = dirs[Math.round((((who.yaw % 360) + 360) % 360) / 45) % 8];
      const set = D.works.pathSet();
      const cells = [];
      let x = Math.floor(who.x), z = Math.floor(who.z), y = Math.floor(who.y), hit = false;
      for (let i = 0; i < 90; i++) {
        const gi = D.routes.idx(x, z);
        if (gi >= 0 && D.routes.grid.y[gi] > 0) y = D.routes.grid.y[gi];
        cells.push({ x, y, z });
        if (i > 1 && set.has(`${x},${z}`)) { hit = true; break; }
        x += dx; z += dz;
      }
      if (!hit) return this.say(`There's no dirt path straight ahead of you within 90 blocks, ${player}. Face toward a path and ask again, or tell me where it should go.`);
      straight = cells; from = cells[0]; to = cells.at(-1);
      label = `path from ${player}'s spot to the road`;
    } else if (fm) {
      const a = /^(here|me)$/.test(fm[1]) && who ? { ...who, name: "here" } : placeAt(fm[1]);
      const b = /^(here|me)$/.test(fm[2]) && who ? { ...who, name: "here" } : placeAt(fm[2]);
      if (!a || !b) return this.say(`I don't know where ${!a ? fm[1] : fm[2]} is. Tell me a place name, or stand there and say "here".`);
      from = a; to = b; label = `path from ${a.name} to ${b.name}`;
    } else if (tm && placeAt(tm[1])) {
      const b = placeAt(tm[1]);
      from = who ?? this.bot.entity.position; to = b; label = `path from ${who ? `${player}'s spot` : "here"} to ${b.name}`;
    } else if (who) {
      const near = D.works.nearestPathCell(who, 120);
      if (!near) return this.say("I can't find any path nearby to connect to.");
      from = who; to = near; label = `path from ${player}'s spot to the road`;
    } else return this.say(`Where should the path go? For example: "lay a path from the stadium to the storehouse" or "lay a path in front of me".`);
    this.busy = { label: `laying the ${label}` };
    if (!t.fast) await this.walkRoute({ x: from.x + 0.5, y: from.y, z: from.z + 0.5 }, { noPaths: true });
    await this.say(`Laying the ${label}. I'll register it in our routes and update the street signs and signposts.`);
    const r = await D.works.newPath(this, { from, to, label, fast: t.fast, straight });
    if (!r.ok) return this.say(`Sorry, ${r.why}.`);
    return this.say(`Done - ${r.blocks} blocks of path${r.project.street ? `, part of ${r.project.street}` : ""}. It's in our route records as project #${r.project.id}; say "undo the ${label}" to take it back.`);
  },
  async rerouteTask(t) {
    const msg = `${t.message ?? ""} ${t.text ?? ""}`.toLowerCase();
    const player = t.player && !D.team.get(t.player)?.bot ? t.player : null;
    const who = player ? await locate(player) : null;
    const streets = D.works.streets.streets;
    let street = streets.find((s) => msg.includes(s.name.toLowerCase()));
    if (!street && who && /\b(this|here|that)\b/.test(msg)) street = streets.map((s) => [s, Math.min(...s.cells.map((c) => Math.abs(c[0] - who.x) + Math.abs(c[2] - who.z)))]).sort((a, b) => a[1] - b[1])[0]?.[0];
    if (!street) return this.say(`Which street should I reroute? Say its name (like "${streets[0]?.name ?? "Pall Mall"}") or stand on it and say "reroute this street".`);
    const via = [];
    const vm = msg.match(/\b(?:via|through|past|by way of) (?:the )?(.+?)(?:[.!?,]|$)/);
    if (vm) {
      if (/^(here|me)\b/.test(vm[1]) && who) via.push({ x: Math.floor(who.x), z: Math.floor(who.z) });
      else { const hit = D.findPlace(vm[1]); if (!hit) return this.say(`I don't know where ${vm[1]} is.`); via.push({ x: hit[1].x, z: hit[1].z }); }
    }
    if (!t.confirmed && !t.fast) {
      this.pending ??= {};
      this.pending[t.player] = { task: { ...t, type: "reroute" }, at: Date.now() };
      return this.say(`Rerouting ${street.name} means taking up its ${street.cells.length} path blocks and laying a new way${via.length ? " through the point you gave" : ""}. Should I do it? Say yes or no.`);
    }
    this.busy = { label: `rerouting ${street.name}` };
    const mid = street.cells[Math.floor(street.cells.length / 2)];
    if (!t.fast) await this.walkRoute({ x: mid[0] + 0.5, y: mid[1] + 1, z: mid[2] + 0.5 }, { noPaths: true });
    const r = await D.works.reroute(this, street, via, { fast: t.fast });
    if (!r.ok) return this.say(`Sorry, ${r.why}.`);
    return this.say(`${street.name} is rerouted: ${r.removed} old path blocks taken up, ${r.laid} new ones laid. Routes, the street sign and signposts are updated (project #${r.project.id}; "undo the reroute of ${street.name}" puts it back).`);
  },
  async undoTask(t) {
    const text = String(t.text ?? "").trim();
    const p = D.works.find(text, this.name);
    if (!p) {
      if (typeof this.undoLast === "function") return this.undoLast();
      return this.say("There's nothing registered to undo.");
    }
    if (p.by !== this.name && !t.confirmed && !t.fast) {
      this.pending ??= {};
      this.pending[t.player] = { task: { ...t, type: "undo" }, at: Date.now() };
      return this.say(`That's ${p.by}'s ${p.kind} "${p.label}" (#${p.id}). Undo it anyway - blocks, labels, paths and directions? Say yes or no.`);
    }
    this.busy = { label: `undoing ${p.label}` };
    await this.say(`Undoing the ${p.label} (#${p.id}): ${p.changes.length} blocks${p.labels.length ? `, ${p.labels.length} labels` : ""}${p.pathCells.length ? `, ${p.pathCells.length} path blocks` : ""}${p.doors.length ? `, ${p.doors.length} doors` : ""}...`);
    const r = await D.works.undo(this, p);
    if (!r.ok) return this.say(`I couldn't undo it: ${r.why}.`);
    return this.say(`Done - the ${p.label} is gone, and our places, routes, street signs and signposts are updated.`);
  },
  async moveTask(t) {
    const msg = `${t.text ?? ""}`.toLowerCase().trim();
    const m = msg.match(/^(?:the |my |our )?(.+?)\s+(?:to|next to|near|over to|by)\s+(?:the )?(.+?)\s*[.!?]?$/);
    if (!m) return this.say('Tell me like this: "move my house next to the stadium" or "move the cottage here".');
    const [, what, where] = m;
    const player = t.player && !D.team.get(t.player)?.bot ? t.player : null;
    const owner = what.match(/^(?:(my|your)|([a-z]+)'s)\s+house$/);
    const npcName = owner ? (owner[1] ? (owner[1] === "your" ? this.name : null) : titleCase(owner[2])) : null;
    const home = npcName ? D.state.houses[npcName] : null;
    let claim = home ? D.state.claims.find((c) => c.by === npcName && c.site && c.site.x === home.x && c.site.z === home.z) : null;
    if (!claim && !home) {
      const proj = D.works.find(what, this.name);
      if (proj?.bbox) claim = { x1: proj.bbox.x1, x2: proj.bbox.x2, z1: proj.bbox.z1, z2: proj.bbox.z2, site: { x: proj.bbox.x1, y: proj.bbox.y1, z: proj.bbox.z1 }, project: proj.id, placeKey: proj.places?.[0] };
      claim ??= D.state.claims.find((c) => c.done && (c.undoLabel ?? c.style ?? "").toLowerCase().replace(/_/g, " ").includes(what.replace(/s$/, "")));
    }
    if (!claim?.site) return this.say(`I only know the exact footprint of buildings we built ourselves, and I can't find "${what}" among them.`);
    const dest = /^(here|me|where i am)\b/.test(where) && player ? await locate(player) : D.findPlace(where)?.[1];
    if (!dest) return this.say(`I don't know where ${where} is.`);
    if (!t.confirmed) {
      this.pending ??= {};
      this.pending[t.player] = { task: { ...t, type: "move" }, at: Date.now() };
      return this.say(`Moving the ${what} (${claim.x2 - claim.x1 + 1}x${claim.z2 - claim.z1 + 1}) to ${where}: I'd copy it to a free spot there, restore the ground where it stood, and move its doors, labels, path and signposts. Should I do it? Say yes or no.`);
    }
    this.busy = { label: `moving the ${what}` };
    const r = await this.moveBuilding(claim, dest, { key: claim.placeKey ?? (npcName ? `${npcName.toLowerCase()} house` : what), npcName, title: npcName ? `${npcName}'s House` : titleCase(what) });
    return this.say(r.ok ? `The ${what} now stands at ${r.x} ${r.z}. Doors, labels, the path to it, street signs and signposts are all updated (project #${r.project}).` : `Sorry, I couldn't move it: ${r.why}.`);
  },
  async moveBuilding(claim, dest, { key, npcName, title }) {
    const w = claim.x2 - claim.x1 + 1, d = claim.z2 - claim.z1 + 1, y1 = claim.site.y;
    let top = y1;
    for (let x = claim.x1; x <= claim.x2; x++) for (let z = claim.z1; z <= claim.z2; z++) for (let y = y1; y <= y1 + 45; y++) { const b = D.team.blockAt(x, y, z); if (b && !/^(air|light|cave_air)$/.test(b.name)) top = Math.max(top, y); }
    const h = top - y1 + 1;
    const paths = D.works.pathSet();
    const PLANT = /^(air|light|short_grass|tall_grass|fern|large_fern|.*flower.*|poppy|dandelion|.*tulip|oxeye_daisy|cornflower|azure_bluet|allium)$/;
    const fits = (ox, oz) => {
      let gy = null;
      for (let x = ox - 1; x <= ox + w; x++) for (let z = oz - 1; z <= oz + d; z++) {
        if (!D.insideCity(x, z) || paths.has(`${x},${z}`)) return null;
        if (D.state.claims.some((c) => c !== claim && x >= c.x1 && x <= c.x2 && z >= c.z1 && z <= c.z2)) return null;
        let g = null;
        for (let y = y1 + 20; y >= y1 - 20; y--) { const b = D.team.blockAt(x, y, z); if (!b) return null; if (!PLANT.test(b.name)) { g = y; break; } }
        const gb = g !== null ? D.team.blockAt(x, g, z) : null;
        if (!gb || !/^(grass_block|dirt|coarse_dirt|podzol|sand|gravel)$/.test(gb.name)) return null;
        if (gy === null) gy = g; else if (Math.abs(g - gy) > 1) return null;
        for (let y = g + 1; y <= g + h; y++) { const b = D.team.blockAt(x, y, z); if (!b || !PLANT.test(b.name)) return null; }
      }
      return gy;
    };
    let site = null;
    for (let r = 0; r <= 40 && !site; r += 2) for (let a = 0; a < Math.max(1, r * 4) && !site; a++) {
      const th = (a / Math.max(1, r * 4)) * 2 * Math.PI;
      const ox = Math.floor(dest.x + Math.cos(th) * r - w / 2), oz = Math.floor(dest.z + Math.sin(th) * r - d / 2);
      const gy = fits(ox, oz);
      if (gy !== null) site = { x: ox, z: oz, y: gy + 1 };
    }
    if (!site) return { ok: false, why: "there is no free flat ground big enough near there" };
    const dx = site.x - claim.x1, dz = site.z - claim.z1, dy = site.y - y1;
    await rcon(`forceload add ${claim.x1} ${claim.z1} ${claim.x2} ${claim.z2}`);
    await rcon(`forceload add ${site.x} ${site.z} ${site.x + w - 1} ${site.z + d - 1}`);
    const p = D.works.create(this.name, "building", `moved ${title}`, { status: "building" });
    for (let x = site.x; x < site.x + w; x++) for (let z = site.z; z < site.z + d; z++) for (let y = site.y; y < site.y + h; y++) {
      const b = D.team.blockAt(x, y, z);
      const props = b ? Object.entries(b.getProperties()) : [];
      p.changes.push([x, y, z, b ? `minecraft:${b.name}${props.length ? `[${props.map(([k, v]) => `${k}=${v}`).join(",")}]` : ""}` : "minecraft:air"]);
    }
    const r = await rcon(`clone ${claim.x1} ${y1} ${claim.z1} ${claim.x2} ${top} ${claim.z2} ${site.x} ${site.y} ${site.z} replace`);
    if (!r || !/Successfully|cloned/i.test(r)) {
      await rcon(`forceload remove ${claim.x1} ${claim.z1} ${claim.x2} ${claim.z2}`);
      await rcon(`forceload remove ${site.x} ${site.z} ${site.x + w - 1} ${site.z + d - 1}`);
      p.status = "failed"; D.works.save();
      return { ok: false, why: `the copy failed (${r ?? "no reply"})` };
    }
    // clear the old spot: undo its original project if we have it (restores the ground exactly), else plain ground
    const old = claim.project ? D.works.get(claim.project) : null;
    if (old && old.status === "done") await D.works.undo(this, old);
    else {
      await rcon(`fill ${claim.x1} ${y1} ${claim.z1} ${claim.x2} ${top} ${claim.z2} minecraft:air`);
      await rcon(`fill ${claim.x1} ${y1 - 1} ${claim.z1} ${claim.x2} ${y1 - 1} ${claim.z2} minecraft:grass_block`);
      const f = readJSON(DATA("doors.json"), { doors: [] });
      f.doors = f.doors.filter((dd) => !(dd.x >= claim.x1 && dd.x <= claim.x2 && dd.z >= claim.z1 && dd.z <= claim.z2));
      writeJSON(DATA("doors.json"), f);
      const gone = D.labels.data.labels.filter((l) => l.door && l.door[0] >= claim.x1 - 1 && l.door[0] <= claim.x2 + 1 && l.door[2] >= claim.z1 - 1 && l.door[2] <= claim.z2 + 1);
      for (const l of gone) { await rcon(`setblock ${l.x} ${l.y} ${l.z} minecraft:air`); if (l.post) await rcon(`setblock ${l.x} ${l.y - 1} ${l.z} minecraft:air`); }
      D.labels.data.labels = D.labels.data.labels.filter((l) => !gone.includes(l));
      D.labels.save();
    }
    await rcon(`kill @e[type=minecraft:item,x=${claim.x1 - 2},y=${y1 - 2},z=${claim.z1 - 2},dx=${w + 4},dy=${h + 4},dz=${d + 4}]`);
    await rcon(`forceload remove ${claim.x1} ${claim.z1} ${claim.x2} ${claim.z2}`);
    await rcon(`forceload remove ${site.x} ${site.z} ${site.x + w - 1} ${site.z + d - 1}`);
    Object.assign(claim, { x1: site.x, x2: site.x + w - 1, z1: site.z, z2: site.z + d - 1, site: { ...claim.site, x: claim.site.x + dx, y: site.y, z: claim.site.z + dz }, project: p.id, done: true });
    if (!D.state.claims.includes(claim)) D.state.claims.push(claim);
    if (npcName && D.state.houses[npcName]) {
      const hs = D.state.houses[npcName];
      const sh = (o) => (o ? { ...o, x: o.x + dx, y: o.y + dy, z: o.z + dz } : o);
      Object.assign(hs, { x: hs.x + dx, y: hs.y + dy, z: hs.z + dz, door: sh(hs.door), inside: sh(hs.inside), project: p.id });
      if (hs.workshop) for (const k of Object.keys(hs.workshop)) hs.workshop[k] = [hs.workshop[k][0] + dx, hs.workshop[k][1] + dy, hs.workshop[k][2] + dz];
    }
    D.saveState();
    if (key) { const cur = D.places[key] ?? {}; D.places[key] = { ...cur, x: (cur.x ?? claim.x1) + dx, y: (cur.y ?? y1) + dy, z: (cur.z ?? claim.z1) + dz, desc: cur.desc ?? `${title} (moved by ${this.name})`, source: cur.source ?? "ai" }; D.savePlaces(); }
    p.status = "done";
    D.works.save();
    D.team.addWork({ by: this.name, type: "move", label: `moved ${title} by ${dx} ${dz}`, status: "done", x: site.x, z: site.z });
    await D.works.registerBuilding(this, { projectId: p.id, placeKey: key, bbox: { x1: site.x, x2: site.x + w - 1, z1: site.z, z2: site.z + d - 1, y1: site.y, y2: site.y + h }, title });
    return { ok: true, x: site.x, z: site.z, project: p.id };
  },

  async placeOwnBed() {
    const home = D.state.houses[this.name];
    const e = home ? D.houseEntrance(home) : this.bot.entity.position.floored();
    const color = this.cfg.color === "green" ? "lime" : this.cfg.color === "aqua" ? "light_blue" : "purple";
    for (let r = 1; r <= 8; r++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
      const x = e.x + dx, y = e.y, z = e.z + dz;
      const a = D.team.blockAt(x, y, z), b = D.team.blockAt(x, y, z + 1), ba = D.team.blockAt(x, y - 1, z), bb = D.team.blockAt(x, y - 1, z + 1);
      const roof = D.team.blockAt(x, y + 3, z);
      if (a?.name !== "air" || b?.name !== "air" || ba?.boundingBox !== "block" || bb?.boundingBox !== "block" || !roof || roof.name === "air") continue;
      if (D.blocksDoorway(x, y, z) || D.blocksDoorway(x, y, z + 1)) continue;
      await rcon(`setblock ${x} ${y} ${z} minecraft:${color}_bed[facing=south,part=foot]`);
      await rcon(`setblock ${x} ${y} ${z + 1} minecraft:${color}_bed[facing=south,part=head]`);
      await sleep(500);
      D.beds.claim({ x, y, z: z + 1 }, { kind: "npc", name: this.name });
      D.team.addWork({ by: this.name, type: "bed", label: `made a new bed (no free bed left)`, status: "done", x, z });
      return this.bot.blockAt(new Vec3(x, y, z + 1));
    }
    return null;
  },

  // ================= carpentry: doors are rebuilt from real wood =================
  async carpentry(doors, t = {}) {
    const byItem = {};
    for (const d of doors) {
      const item = d.lower.match(/minecraft:([a-z_]+_door)/)?.[1];
      if (item) (byItem[item] ??= []).push(d);
    }
    await D.inventory.refresh();
    const plans = [], lacking = [];
    for (const [item, list] of Object.entries(byItem)) {
      const wood = item.replace(/_door$/, "");
      const planks = `${wood}_planks`, logs = { crimson: "crimson_stem", warped: "warped_stem", bamboo: "bamboo_block" }[wood] ?? `${wood}_log`;
      const fromStore = Math.min(D.inventory.count(item), list.length);
      const toMake = list.length - fromStore;
      const batches = Math.ceil(toMake / 3);
      const plNeed = batches * 6, plUse = Math.min(D.inventory.count(planks), plNeed);
      const logNeed = Math.ceil((plNeed - plUse) / 4), logUse = Math.min(D.inventory.count(logs), logNeed);
      const short = logNeed - logUse;
      if (short > 0) lacking.push(`${short} ${pretty(logs)} (or ${short * 4} ${pretty(planks)}) for ${pretty(item)}s`);
      plans.push({ item, list, fromStore, batches, plUse, logUse, short, planks, logs, wood });
    }
    const allowSummon = t.fast || t.confirmed;
    if (lacking.length && !allowSummon && t.player && !t.duty) {
      this.pending ??= {};
      this.pending[t.player] = { task: { ...t, type: "repair" }, at: Date.now() };
      await this.say(`To rebuild ${doors.length} door${doors.length > 1 ? "s" : ""} we're short on wood: ${lacking.join(", ")}. Should I summon the missing wood? Say yes or no.`);
      return { fixed: 0, waiting: true };
    }
    // materials first: storehouse doors, then planks and logs to the workshop crafting table
    const workable = [];
    for (const p of plans) {
      if (p.short > 0 && !allowSummon) {
        // on our own we only fix what the wood allows and report the rest
        const canMake = Math.floor(((p.plUse + p.logUse * 4) / 6)) * 3;
        p.list = p.list.slice(0, p.fromStore + canMake);
        D.team.addWork({ by: this.name, type: "needs", label: `need ${p.short} ${pretty(p.logs)} to rebuild ${pretty(p.item)}s`, status: "done" });
      }
      if (!p.list.length) continue;
      if (p.fromStore) await D.inventory.withdraw(p.item, p.fromStore);
      if (p.plUse) await D.inventory.withdraw(p.planks, p.plUse);
      if (p.logUse) await D.inventory.withdraw(p.logs, p.logUse);
      workable.push(p);
    }
    if (!workable.length) return { fixed: 0 };
    if (!t.fast && workable.some((p) => p.list.length > p.fromStore)) {
      await this.hold("iron_axe");
      if (workable.some((p) => p.logUse)) await this.workAt({ pos: D.behaviors.workshop.crafting_table, kind: "carpentry", sound: "minecraft:item.axe.strip" }, 3);
      await this.workAt({ pos: D.behaviors.workshop.crafting_table, kind: "carpentry", sound: "minecraft:block.wood.hit" }, 4);
    }
    let fixed = 0;
    const DIRS = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
    for (const p of workable) {
      for (const d of p.list) {
        if (this.cancel) break;
        if (!t.fast) {
          const [dx, dz] = DIRS[d.facing] ?? [0, 0];
          const side = [[dx, dz], [-dx, -dz]].map(([a, b]) => ({ x: d.x + a * 2, z: d.z + b * 2 })).find((c) => D.team.blockAt(c.x, d.y, c.z)?.name === "air") ?? { x: d.x, z: d.z };
          await this.walkRoute({ x: side.x + 0.5, y: d.y, z: side.z + 0.5 }, { noPaths: true });
          await this.hold(p.item);
          await this.bot.lookAt(new Vec3(d.x + 0.5, d.y + 1, d.z + 0.5), true).catch(() => {});
          this.bot.swingArm();
        }
        await rcon(`setblock ${d.x} ${d.y} ${d.z} ${d.lower}`);
        if (d.upper) await rcon(`setblock ${d.x} ${d.y + 1} ${d.z} ${d.upper}`);
        await rcon(`playsound minecraft:block.wooden_door.close block @a ${d.x} ${d.y} ${d.z} 1 1`);
        fixed++;
        await sleep(300);
      }
    }
    await this.hold("air");
    await D.inventory.refresh();
    return { fixed, summoned: allowSummon && lacking.length > 0 };
  },

  async animalAction(t) {
    const { FOOD, TAME_ITEM, TAMEABLE } = require("../animals");
    const text = `${t.text ?? ""} ${t.message ?? ""}`.toLowerCase();
    const verb = text.match(/\b(catch|lasso|leash|bring|lead|tame|feed|pet|cuddle|find|where)\b/)?.[1] ?? "pet";
    const near = D.team.snapshot.players[t.player] ?? this.bot.entity.position;
    if (!D.animals.list().length || Date.now() - Date.parse(D.animals.reg.at ?? 0) > 30 * 60000) await D.animals.census();
    const a = D.animals.find(text, near);
    if (!a) return this.say(`I can't find that animal in town. ${D.animals.summary(6)}`);
    const live = await D.animals.readOne(a.uuid);
    if (!live) { D.animals.update(a.uuid, { status: "gone" }); return this.say(`${a.name ?? `That ${a.type}`} isn't around any more.`); }
    const label = a.name ? `${a.name} the ${a.type}` : `the ${a.type}`;
    if (/find|where/.test(verb)) return this.say(`${titleCase(label)} is at ${live.pos.x} ${live.pos.y} ${live.pos.z}${a.near ? `, near the ${a.near}` : ""}.`);
    this.busy = { label: `${verb === "lasso" || verb === "leash" ? "catch" : verb}ing ${label}` };
    // walk over to it (it may wander, so re-check where it is on arrival)
    const walkTo = async () => {
      const p = (await D.animals.readOne(a.uuid))?.pos ?? live.pos;
      await this.walkRoute({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 }, { noPaths: true });
      const q = (await D.animals.readOne(a.uuid))?.pos ?? p;
      await this.goTo(q.x, q.y, q.z, 2, 15000);
      await this.bot.lookAt(new Vec3(q.x + 0.5, q.y + 0.8, q.z + 0.5), true).catch(() => {});
      return q;
    };
    const hearts = (n = 7) => rcon(`execute as ${a.uuid} at @s run particle minecraft:heart ~ ~1 ~ 0.4 0.3 0.4 0 ${n}`);
    const withdrawFirst = async (ids, n = 1) => { await D.inventory.refresh(); for (const id of ids) if (D.inventory.count(id) >= n) { await D.inventory.withdraw(id, n); return id; } return null; };

    if (/pet|cuddle/.test(verb)) {
      await walkTo();
      for (let i = 0; i < 3; i++) { this.bot.swingArm(); await sleep(400); }
      await hearts();
      await rcon(`execute as ${a.uuid} at @s run playsound minecraft:entity.${a.type}.ambient neutral @a ~ ~ ~ 1 1.1`);
      await this.say(`${a.name ? `Who's a good ${a.type}? ${a.name} is!` : `Aww, this ${a.type} likes a scratch behind the ears.`}`);
      return `petted ${label}`;
    }
    if (verb === "feed") {
      const food = FOOD[a.type] ?? ["wheat"];
      const got = await withdrawFirst(food);
      if (!got && !t.fast && !t.confirmed) {
        this.pending ??= {};
        this.pending[t.player] = { task: { ...t, type: "animal" }, at: Date.now() };
        return this.say(`We have no ${food.map(pretty).join(" or ")} in the storehouse for ${label}. Should I summon some? Say yes or no.`);
      }
      await walkTo();
      await this.hold(got ?? food[0]);
      this.bot.swingArm();
      await rcon(`execute as ${a.uuid} at @s run playsound minecraft:entity.generic.eat neutral @a ~ ~ ~ 1 1`);
      if (!live.baby) await rcon(`data merge entity ${a.uuid} {InLove:600}`);
      await rcon(`effect give ${a.uuid} minecraft:regeneration 5 1 true`);
      await hearts();
      await this.hold("air");
      await this.say(`Fed ${label} some ${pretty(got ?? food[0])}${got ? " from the storehouse" : ""}.`);
      return `fed ${label}`;
    }
    if (verb === "tame") {
      if (!TAMEABLE.has(a.type)) return this.say(`${titleCase(pretty(a.type))}s can't be tamed - but I can feed, pet or catch one.`);
      if (live.tame) return this.say(`${titleCase(label)} is already tame.`);
      const need = TAME_ITEM[a.type];
      let used = null;
      if (need) {
        used = await withdrawFirst([need, ...(a.type === "cat" ? ["salmon"] : [])], a.type === "wolf" ? 3 : 1);
        if (!used && !t.fast && !t.confirmed) {
          this.pending ??= {};
          this.pending[t.player] = { task: { ...t, type: "animal" }, at: Date.now() };
          return this.say(`Taming a ${a.type} takes ${pretty(need)}s and the storehouse has none. Should I summon some? Say yes or no.`);
        }
      }
      await walkTo();
      if (need) await this.hold(used ?? need);
      for (let i = 0; i < 4; i++) { this.bot.swingArm(); await rcon(`execute as ${a.uuid} at @s run particle minecraft:smoke ~ ~1 ~ 0.3 0.3 0.3 0 3`); await sleep(500); }
      const ownerName = t.player && !D.team.get(t.player)?.bot ? t.player : this.name;
      const uuid = (await rcon(`data get entity ${ownerName} UUID`))?.match(/\[I; [-\d, ]+\]/)?.[0];
      const name = a.name ?? null;
      const nbt = /horse|donkey|mule|llama/.test(a.type) ? `{Tame:1b,Temper:100${uuid ? `,Owner:${uuid}` : ""}${name ? `,CustomName:"${name}"` : ""}}` : `{${uuid ? `Owner:${uuid},` : ""}Sitting:0b${name ? `,CustomName:"${name}"` : ""}}`;
      const r = await rcon(`data merge entity ${a.uuid} ${nbt}`);
      await hearts(10);
      await this.hold("air");
      D.animals.update(a.uuid, { tame: true, ownerName });
      return this.say(r && /Modified/i.test(r) ? `${titleCase(label)} is tame now - ${ownerName === t.player ? `it's yours, ${t.player}` : "welcome to the family"}!` : `${titleCase(label)} wouldn't let me tame it. Maybe later.`);
    }
    // catch / bring / lead: put it on a lead and walk it where it belongs
    const toMe = /\b(to me|here|to us|over here)\b/.test(text) || ["wolf", "cat", "parrot"].includes(a.type);
    const pens = D.behaviors.animalPens, stable = D.behaviors.stable;
    const dest = toMe && t.player ? null : /horse|donkey|mule|llama|camel/.test(a.type) ? { ...stable, name: "the stable" } : { ...pens, name: "the animal pens" };
    await walkTo();
    await this.hold("lead");
    const npcUuid = (await rcon(`data get entity ${this.name} UUID`))?.match(/\[I; [-\d, ]+\]/)?.[0];
    if (npcUuid) await rcon(`data merge entity ${a.uuid} {leash:${npcUuid}}`);
    await rcon(`execute as ${a.uuid} at @s run playsound minecraft:item.lead.tied neutral @a ~ ~ ~ 1 1`);
    await this.say(`Got ${label} on a lead! Taking it to ${dest ? dest.name : t.player}.`);
    const tug = setInterval(() => {
      rcon(`execute as ${this.name} at @s unless entity ${a.uuid}[distance=..4] rotated as @s run tp ${a.uuid} ^ ^ ^-2`).catch(() => {});
    }, 1200);
    try {
      if (dest) await this.walkRoute({ x: dest.x + 0.5, y: dest.y, z: dest.z + 0.5 }, { noPaths: true });
      else await this.comeToPlayer(t.player);
    } finally {
      clearInterval(tug);
      await rcon(`data remove entity ${a.uuid} leash`);
      await rcon(`execute as ${this.name} at @s rotated as @s run tp ${a.uuid} ^ ^ ^1.5`);
      await this.hold("air");
    }
    const now = await D.animals.readOne(a.uuid);
    if (now) D.animals.update(a.uuid, { pos: now.pos, near: D.animals.nearestPlace(now.pos) });
    await this.say(`Here's ${label}${dest ? ` at ${dest.name}` : ""}!`);
    return `caught ${label}`;
  },

  // ================= railway upkeep: empty carts go back to the nearest station chest =================
  async cleanCarts(t = {}) {
    const carts = await D.carts.emptyCarts();
    if (!carts.length) { if (t.player) await this.say("The tracks are clear - no stray minecarts."); for (const s of D.carts.stations()) await D.carts.refill(s); return "tracks already clear"; }
    if (t.player || D.team.humans().length) await this.say(`Collecting ${carts.length} empty minecart${carts.length > 1 ? "s" : ""} off the tracks and taking them to the stations.`);
    const groups = new Map();
    for (const c of carts.slice(0, 9)) {
      const st = D.carts.nearestStation(c.pos);
      if (!st) continue;
      if (!groups.has(st.name)) groups.set(st.name, { st, list: [] });
      groups.get(st.name).list.push(c);
    }
    let stored = 0;
    for (const { st, list } of groups.values()) {
      let carried = 0;
      for (const c of list) {
        if (this.cancel) break;
        if (!t.fast) {
          const cell = D.routes.nearestWalkable(c.pos.x, c.pos.z, 6);
          const gy = cell ? D.routes.grid.y[D.routes.idx(cell.x, cell.z)] : Math.floor(c.pos.y);
          await this.walkRoute({ x: (cell?.x ?? Math.floor(c.pos.x)) + 0.5, y: gy, z: (cell?.z ?? Math.floor(c.pos.z)) + 0.5 }, { noPaths: true });
          if (c.pos.y - this.bot.entity.position.y > 3) await this.reachUp(Math.floor(c.pos.x), Math.floor(c.pos.y), Math.floor(c.pos.z));
          await this.bot.lookAt(new Vec3(c.pos.x, c.pos.y + 0.4, c.pos.z), true).catch(() => {});
          for (let i = 0; i < 3; i++) { this.bot.swingArm(); await sleep(250); }
        }
        const k = await rcon(`kill ${c.uuid}`);
        await rcon(`kill @e[type=minecraft:item,x=${Math.floor(c.pos.x) - 2},y=${Math.floor(c.pos.y) - 2},z=${Math.floor(c.pos.z) - 2},dx=4,dy=4,dz=4,nbt={Item:{id:"minecraft:minecart"}}]`);
        if (k && /Killed/i.test(k)) { carried++; await this.hold("minecart"); await rcon(`playsound minecraft:entity.item.pickup player @a ${c.pos.x} ${c.pos.y} ${c.pos.z} 1 1`); }
        await this.dropScaffold();
      }
      if (!carried) continue;
      if (!t.fast) await this.gotoPlace(`${st.name} platform`);
      await this.workAt({ pos: st.chest, kind: `${st.name} cart chest`, sound: "minecraft:block.chest.open" }, 1).catch(() => {});
      stored += await D.carts.store(st, carried);
      await D.carts.refill(st);
      await this.hold("air");
    }
    const msg = `put ${stored} minecart${stored === 1 ? "" : "s"} back into the station chests`;
    if (t.player) await this.say(`Done - I ${msg}.`);
    return msg;
  },

  async craftChore() {
  await D.inventory.refresh();
  const wants = [["torch", 16, { coal: 1, stick: 1 }, 4], ["arrow", 32, { flint: 1, stick: 1, feather: 1 }, 4], ["bread", 12, { wheat: 3 }, 1]];
  for (const [id, target, needs, makes] of wants) {
    if (D.inventory.count(id) >= target) continue;
    if (!Object.entries(needs).every(([m, n]) => D.inventory.count(m) >= n * 2)) continue;
    const station = this.workshopFor(id, false);
    for (const [m, n] of Object.entries(needs)) await D.inventory.withdraw(m, n * 2);
    await this.workAt(station, 5);
    await store.deposit(`minecraft:${id}`, makes * 2);
    await D.inventory.refresh();
    return `crafted ${makes * 2} ${id} for the storehouse`;
  }
  return this.wander();
},

  async recoverBedTask() {
    const home = D.state.houses[this.name];
    const e = home ? D.houseEntrance(home) : null;
    const b = D.beds.recoverBed(this.name, e);
    if (!b) return this.say("I couldn't find a bed near my house to claim.");
    await rcon(`execute positioned ${b.x} ${b.y} ${b.z} run data remove entity @e[type=minecraft:villager,distance=..3,limit=1] Brain.memories."minecraft:home"`);
    await rcon(`execute positioned ${b.x} ${b.y} ${b.z} run tp @e[type=minecraft:villager,distance=..3,limit=1] ~2 ~ ~`);
    await this.say(`Recovered my bed at ${b.x} ${b.y} ${b.z}! It is reserved for me now.`);
    return "recovered bed";
  },
  async recoverBeesTask() {
    await this.gotoPlace("storehouse apiary");
    const count = await store.ensureBees();
    await this.say(count ? `Repopulated the apiary with ${count} bees!` : "The beehives already have active bees buzzing around!");
    return `${count} bees recovered`;
  },
};

module.exports = {
  activitiesMethods,
};
