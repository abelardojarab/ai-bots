// Villager News: the Wolf Ridge Gazette. Qwen (mayor) writes a short town newspaper from what really happened
// (shared work log, to-do list, animals, villagers, streets, stock). It goes into a lectern at the plaza, any NPC hands
// a copy to a player who asks, and villagers gossip the headlines to players walking past.
const path = require("path");
const { log, rcon, readJSON, writeJSON } = require("./core");
const { blockIs } = require("./blockview");

const FILE = path.join(__dirname, "..", "news.json");
const clean = (s) => String(s ?? "").replace(/["\\\n\r]/g, " ").replace(/\s+/g, " ").trim();

class News {
  constructor(D) {
    this.D = D;
    this.data = readJSON(FILE, { issues: [], lectern: null, gossipAt: {} });
    // the town history: one short line per issue, kept much longer than the full issues
    this.data.history ??= this.data.issues.map((i) => ({ number: i.number, at: i.at, headline: i.headline, items: i.items.slice(0, 3) }));
  }
  save() { this.data.issues = this.data.issues.slice(-30); this.data.history = (this.data.history ?? []).slice(-300); writeJSON(FILE, this.data); }
  // newest first, for NPC prompts and answers
  historyText(n = 8) {
    return (this.data.history ?? []).slice(-n).reverse().map((h) => `#${h.number} (${h.at.slice(0, 16).replace("T", " ")}) ${h.headline}${h.items?.length ? `: ${h.items.join(" / ")}` : ""}`).join("; ");
  }
  latest() { return this.data.issues.at(-1) ?? null; }

  facts() {
    const D = this.D;
    const since = Date.now() - 3 * 3600000;
    const work = D.team.work.entries.filter((w) => w.started >= since && w.status === "done" && !/^(ask|split|report|admin)$/.test(w.type))
      .slice(-25).map((w) => `${w.by}: ${w.label ?? w.type}${w.result ? ` (${String(w.result).slice(0, 60)})` : ""}`);
    const done = D.todo.data.items.filter((i) => i.status === "done" && Date.parse(i.finished ?? 0) >= since).map((i) => `${i.assignee} finished "${i.text}" for ${i.by}`);
    const open = D.todo.open().map((i) => i.text);
    const vil = D.villagers.list();
    const star = vil.length ? vil[Math.floor(Math.random() * vil.length)] : null;
    const chat = D.chatlog.recent(12, 1200);
    return { work, todoDone: done, todoOpen: open.slice(0, 5), animals: D.animals.countsText(), villagers: `${vil.length} villagers; last check: ${JSON.stringify(D.villagers.lastCheck() ?? {})}`.slice(0, 300),
      villagerOfTheDay: star ? `${star.name} the ${star.profession} (${star.house})` : null, streets: D.works.streets.streets.slice(-3).map((s) => s.name), stock: D.inventory.summary(12), chat };
  }

  async write(author) {
    const D = this.D;
    const f = this.facts();
    const n = (this.data.issues.at(-1)?.number ?? 0) + 1;
    let text = "";
    const system = "You write the Wolf Ridge Gazette, a cheerful one-page newspaper for a Minecraft village read by a kid and his dad. Use ONLY the facts given - never invent events. " +
      "Output exactly 5 lines, no markdown: line 1 a headline written in capital letters (max 40 chars); lines 2-4 short news items in normal sentence case, NOT capitals (max 110 chars each, name who did what); line 5 'Villager of the day: ...' with one friendly sentence about that villager.";
    // the mayor writes it; if her model returns nothing, another unpaid NPC's model tries
    const writers = [author, ...D.team.online().filter((m) => m !== author && !m.cfg.paid)];
    for (const w of writers) {
      try { text = await require("./core").chatLLM(w.cfg.llm, system, JSON.stringify(f), { maxTokens: 2500, timeoutMs: 120000 }); } catch (e) { log("news", `${w.name} LLM failed:`, e.message); }
      if (text.split("\n").filter((s) => s.trim()).length >= 3) break;
    }
    log("news", "draft:", text.replace(/\s+/g, " ").slice(0, 300));
    let lines = text.replace(/\*\*|^#+\s*/gm, "").split("\n").map((s) => clean(s).replace(/^(\d+[.)]|[-*•]|line \d+:?)\s*/i, "")).filter(Boolean).slice(0, 5);
    if (lines.length < 3) {
      const uniq = [...new Set([...f.todoDone, ...f.work].map((w) => w.replace(/\s*\(.*\)$/, "")))].filter((w) => !/undo|undid/.test(w)).slice(-3);
      lines = [`NEWS FROM WOLF RIDGE - ISSUE ${n}`, ...(uniq.length ? uniq : ["A peaceful day in Wolf Ridge."]).map((w) => w.slice(0, 110)), f.villagerOfTheDay ? `Villager of the day: ${f.villagerOfTheDay}.` : ""].filter(Boolean);
    }
    const issue = { number: n, at: new Date().toISOString(), by: author.name, headline: lines[0], items: lines.slice(1) };
    this.data.issues.push(issue);
    this.data.history.push({ number: n, at: issue.at, headline: issue.headline, items: issue.items.slice(0, 3).map((s) => s.slice(0, 90)) });
    this.save();
    await this.placeLectern(issue);
    const humans = D.team.humans();
    if (humans.length) {
      await rcon(`tellraw @a ["",{"text":"[Villager News] ","color":"gold","bold":true},{"text":"${clean(issue.headline)}","color":"yellow"},{"text":" - read the Gazette at the plaza lectern, or ask any of us for a copy.","color":"gray"}]`);
    }
    D.team.addWork({ by: author.name, type: "news", label: `wrote Gazette #${n}: ${issue.headline}`.slice(0, 80), status: "done" });
    log("news", `Gazette #${n}: ${issue.headline}`);
    return issue;
  }

  book(issue) {
    // earlier issues' headlines as "Earlier news" pages (the town's history in the book)
    const earlier = (this.data.history ?? []).filter((h) => h.number < issue.number).slice(-15).reverse()
      .map((h) => `#${h.number} ${h.at.slice(5, 10)} ${clean(h.headline)}`.slice(0, 60));
    const histPages = [];
    for (let i = 0; i < earlier.length; i += 5) histPages.push(`Earlier news\\n\\n${earlier.slice(i, i + 5).join("\\n")}`);
    const pages = [
      `WOLF RIDGE GAZETTE\\nIssue ${issue.number}\\n\\n${clean(issue.headline)}`,
      ...issue.items.map((s) => clean(s)),
      ...histPages,
    ].map((p) => `"${p.slice(0, 320)}"`);
    // RCON drops packets over ~1446 bytes without answering (the restore then times out every minute and
    // stalls every other command for 8 s), so trim history pages, then item pages, until the command fits.
    const build = () => `minecraft:written_book[written_book_content={title:"Gazette ${issue.number}",author:"${issue.by}",pages:[${pages.join(",")}]}]`;
    const LIMIT = 1200; // leaves room for the "data merge block x y z {Book:{...}}" wrapper
    while (build().length > LIMIT && pages.length > 1) pages.pop();
    return build();
  }
  // a lectern next to the plaza with the newest issue
  async placeLectern(issue) {
    const D = this.D;
    let L = this.data.lectern;
    if (!L) {
      const plaza = D.allPlaces().plaza;
      if (!plaza) return;
      const set = D.works.pathSet();
      const spot = D.works.signSpot(plaza.x, plaza.y, plaza.z, set) ?? D.works.signSpot(plaza.x + 4, plaza.y, plaza.z + 4, set);
      if (!spot) { log("news", "no room for a lectern at the plaza"); return; }
      // face away from a wall (the reader stands on the open side)
      const FACE = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }, OPP = { north: "south", south: "north", east: "west", west: "east" };
      const solid = (f) => D.team.blockAt(spot.x + FACE[f][0], spot.y, spot.z + FACE[f][1])?.boundingBox === "block";
      const facing = Object.keys(FACE).find((f) => solid(OPP[f]) && !solid(f)) ?? Object.keys(FACE).find((f) => !solid(f)) ?? "south";
      L = this.data.lectern = { x: spot.x, y: spot.y, z: spot.z, facing };
      this.save();
    }
    await rcon(`setblock ${L.x} ${L.y} ${L.z} minecraft:air`);
    await rcon(`setblock ${L.x} ${L.y} ${L.z} minecraft:lectern[facing=${L.facing ?? "south"},has_book=true]`);
    const spec = this.book(issue).replace(/^minecraft:written_book\[written_book_content=/, "").replace(/\]$/, "");
    const merged = await rcon(`data merge block ${L.x} ${L.y} ${L.z} {Book:{id:"minecraft:written_book",count:1,components:{"minecraft:written_book_content":${spec}}}}`);
    if (merged === null) {
      // don't hammer the server every minute with a command it can't take; try again in half an hour
      this._lecternBackoffUntil = Date.now() + 30 * 60000;
      log("news", "the Gazette book didn't fit into the lectern (rcon failed); pausing lectern restores for 30 min");
    }
    // the Gazette label in the town style
    const place = "gazette lectern";
    if (!D.labels.data.labels.some((l) => l.place === place)) {
      const l = { kind: "standing", post: true, rotation: 0, x: L.x, y: L.y + 1, z: L.z + 1, place, title: "Village Gazette", subtitle: "Read the news", group: "street" };
      const above = D.team.blockAt(l.x, l.y, l.z), below = D.team.blockAt(l.x, l.y - 1, l.z);
      if (above?.name === "air" && below?.name === "air") { D.labels.data.labels.push(l); D.labels.save(); await D.labels.place(l); }
    }
    if (!D.places.places[place]) {
      D.places.places[place] = { x: L.x, y: L.y, z: L.z,
        desc: "the Wolf Ridge Gazette lectern (Villager News) at the plaza",
        aliases: ["gazette", "newspaper", "news"] };
      D.savePlaces();
    }
  }
  // The plaza lectern must always hold the newest Gazette: restore it if someone breaks it, takes the book or swaps it.
  async ensureLectern(checkLabel = false) {
    const D = this.D;
    const L = this.data.lectern, issue = this.latest();
    if (!L || !issue) return false;
    if (this._lecternBackoffUntil && Date.now() < this._lecternBackoffUntil) return false;
    let why = null;
    const is = (state) => blockIs(L.x, L.y, L.z, `lectern[${state}]`);
    const hasBook = await is("has_book=true");
    const facing = hasBook && await is(`facing=${L.facing ?? "south"}`);
    if (hasBook === false) {
      why = "the lectern or its book was missing";
    } else if (facing === false) {
      why = "the lectern was turned the wrong way";
    } else if (facing) {
      const title = await rcon(`data get block ${L.x} ${L.y} ${L.z} Book.components."minecraft:written_book_content".title`);
      if (title && !title.includes(`Gazette ${issue.number}`)) {
        why = "the book in the lectern wasn't the newest Gazette";
      }
    }
    if (why) {
      await this.placeLectern(issue);
      log("news", `restored the Gazette lectern (${why})`);
      D.team.addWork({ by: "town", type: "news", label: `restored the Gazette lectern: ${why}`, status: "done", x: L.x, z: L.z });
    }
    if (checkLabel) {
      const l = D.labels.data.labels.find((x) => x.place === "gazette lectern");
      if (l && await D.labels.place(l)) { log("news", "rebuilt the Gazette sign"); why ??= "sign rebuilt"; }
    }
    return !!why;
  }
  async giveCopy(player) {
    const issue = this.latest();
    if (!issue) return false;
    const r = await rcon(`give ${player} ${this.book(issue)} 1`);
    return !!r && /Gave|given/i.test(r);
  }

  // villagers near a player share a headline now and then
  async gossipTick() {
    const D = this.D;
    const issue = this.latest();
    if (!issue) return;
    for (const h of D.team.humans()) {
      if (Date.now() - (this.data.gossipAt[h] ?? 0) < 4 * 60000) continue;
      const r = await rcon(`execute at ${h} as @e[type=minecraft:villager,distance=..5,limit=1,sort=nearest] run data get entity @s CustomName`);
      const name = r?.match(/entity data: "([^"]+)"/)?.[1];
      if (!name) continue;
      this.data.gossipAt[h] = Date.now();
      const reg = D.villagers.list().find((v) => v.name === name);
      const item = issue.items[Math.floor(Math.random() * issue.items.length)] ?? issue.headline;
      const opener = ["Did you hear?", "Big news!", "Psst,", "Have you read the Gazette?", "Word around town:"][Math.floor(Math.random() * 5)];
      await rcon(`tellraw ${h} ["",{"text":"<${clean(name)}${reg ? ` the ${reg.profession}` : ""}> ","color":"green"},{"text":"${clean(opener)} ${clean(item)}"}]`);
      await rcon(`execute at ${h} as @e[type=minecraft:villager,distance=..5,limit=1,sort=nearest] at @s run playsound minecraft:entity.villager.ambient neutral ${h} ~ ~ ~ 1 1`);
    }
    this.save();
  }
}

module.exports = { News };
