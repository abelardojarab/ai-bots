const { NAMES, withoutAssignee } = require("../npcs");

function ensureAddressed(text, target) {
  if (!text || !target) return text;
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();
  const tLower = target.toLowerCase();
  const pattern = new RegExp(`^(hey|hi|hello|sorry|good morning|good afternoon|good evening)?\\s*${tLower}\\b`, "i");
  if (pattern.test(lower)) return trimmed;
  if (/^(everyone|everybody|team|all|both)\b/i.test(lower)) return trimmed;
  for (const b of NAMES) {
    if (new RegExp(`^${b}\\b`, "i").test(lower)) return trimmed;
  }
  return `${target}, ${trimmed}`;
}

// Subsystem module for NPC behaviors
const path = require("path");
const { Vec3 } = require("vec3");
const { goals } = require("mineflayer-pathfinder");
const { log, sleep, withTimeout, rcon, locate, chatLLM, webSearch, webFetch, readJSON, writeJSON } = require("../core");
const { viewOf, areaReport, dir } = require("../perception");
const crafting = require("../crafting");
const store = require("../storehouse");
const { getContext } = require("../context");
const { RULE_LIMITS } = require("../lessons");
const { outingAsked, animalAsked } = require("./outings");
const { FURNITURE } = require("./furniture");
// the mayor's queue of projects: at most this many, each for at most this
// many days
const MAX_PROPOSALS = 10;
const PROPOSAL_DAYS = 7;
const DAY_MS = 86400000;

// words of a chat message that ask about the world as it is now, and words
// that keep such a question inside the town
const buildWordPattern = (words) =>
  new RegExp(`\\b(${words.join("|")})\\b`, "i");
const LIVE_PATTERN = buildWordPattern(["weather", "forecast", "temperature",
  "news", "who won", "winner", "score", "price", "stock market", "latest",
  "current(ly)?", "today", "tonight", "tomorrow", "this (week|year)",
  "release date", "world cup", "election", "president"]);
const TOWN_PATTERN = buildWordPattern(["our", "town", "city", "villagers?",
  "minecraft", "storehouse", "agenda", "gazette"]);

const DATA = (f) => path.join(__dirname, "..", "..", f);
const titleCase = (s) => String(s).replace(/\b[a-z]/g, (c) => c.toUpperCase());
const pretty = (s) => String(s ?? "").replace(/^minecraft:/, "").replace(/_/g, " ");
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// Dynamic proxy for context backward-compatibility
const EXTRA_ACTIONS = () => require("./actions").EXTRA; // lazy: actions.js loads after dialogue.js
const approval = require("../approval");
const { readAction } = require("./actiontext");
const { stepList, onlyWalked, WALKED } = require("./todosteps");
const ONE_COMMAND = "The command is one of the actions above without "
  + '"ACTION:". It is empty when none of them can do this task.';
const { greeting } = require("../welcome");
const { mayOrder } = require("../operators");
const { dayPhase } = require("../villagers");
const { cityPhrase } = require("../citystyle");
const { automationReport } = require("../automation");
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


const FACTS = {
  places: /\b(main|important|key|all( the)?)\s+(locations?|places?)\b|\bwhere can (i|we) go\b|\blist (of |all )?(the )?(locations?|places?)\b|\bwhat (locations?|places?)\b/i,
  villagers: /\bvillagers?\b[^?]*\b(names?|who|list|called|jobs?|doing)\b|\b(names?|list|who are)\b[^?]*\bvillagers?\b/i,
  walls: /\b(city walls?|outer walls?|the walls?|edges?|borders?|boundar(y|ies)|contour|city limits?|how big is the city)\b/i,
  stock: /\b(what|how much|how many|list)\b[^?]*\b(resources|stock|in the storehouse|do we have|items do we)\b/i,
  stadium: /\bstadium\b[^?]*\b(size|dimensions?|how big)\b|\b(size|dimensions?|how big)\b[^?]*\bstadium\b/i,
  agenda: /\b(agenda|schedule|plan for today|what are you doing today)\b/i,
  lessons: /\b(lessons?|what (have|did) you (learn|learned)|learned from|mistakes|track record)\b/i,
  nation: /\b(state of the (nation|city|town)|national goals?|how is the (nation|city|town) doing|nation dashboard)\b/i,
  milestones: /\b(milestones?|town progress|achievements?|long[- ]term goals?)\b/i,
  reflections: /\b(reflections?|town memories|insights?|what do you remember about the town)\b/i,
};
// what a message must be about for persona() to add a block
const TOPIC = {
  home: new RegExp("\\b(house|home|furnish|furniture|bed|"
    + Object.keys(FURNITURE).join("|").replace(/_/g, " ")
    + "|wardrobe|armou?r|outfit|clothes|tool|sword|pantry"
    + "|food|cook|meal|breakfast|lunch|dinner|eat|hungry|shop)", "i"),
  walls: /\b(gate|train|station|wall)/i,
  chests: /\b(where|how many|chest|stor(?:e|age|ing)|find|item|stock)/i,
  atlas: new RegExp("\\b(structure|village|outpost|temple|dungeon"
    + "|ruin|explor|expedition|trip|rail)", "i"),
  history: new RegExp("\\b(history|before|earlier|past|ago|remember"
    + "|used to|last (week|time)|gazette|news)", "i"),
};
const YES = /^\s*(yes|yeah|yep|sure|ok|okay|do it|go ahead|please do|confirm|summon it)\b/i;
const NO = /^\s*(no|nope|don'?t|cancel|never ?mind|stop)\b/i;

// Returns what a to-do says, with its first wording if the mayor has
// rewritten it.
const wording = ({ text, asked }) =>
  `"${text}"${asked ? ` (first asked as "${asked}")` : ""}`;

// Sets a blocked to-do aside, because no action can do it: the mayor tells
// why, as far as its model gave a reason.
async function giveUpTodo(item, mayor, why) {
  const reason = typeof why === "string" && why.trim()
    || "No action can do it.";
  await mayor.say(`To-do #${item.id} "${item.text}" is beyond us, so I am `
    + `setting it aside. ${reason}`);
  D.todo.update(item.id, { status: "abandoned",
    finished: new Date().toISOString() }, `${mayor.name}: ${reason}`);
}

const dialogueMethods = {
  mainPlacesText() {
    const all = D.allPlaces();
    // a place whose signpost shows another name (behaviors.signposts.names)
    // is listed with it, so players hear the name the signpost shows
    const names = D.behaviors.signposts?.names ?? {};
    const called = (place) => {
      const display = names[place];
      return display && display.toLowerCase() !== place.toLowerCase()
        ? `${place}, called ${display}` : place;
    };
    const main = D.behaviors.mainPlaces.map((place) => {
      const spot = all[place];
      return spot ? `${called(place)} (${spot.x} ${spot.y} ${spot.z})` : null;
    }).filter(Boolean);
    const outside = [...(D.behaviors.cityOutsideWalls ?? []),
      ...(D.land?.districts() ?? [])].map((p) => p.name);
    return `Main places in our city: ${main.join(", ")}.` + (outside.length ? ` Also part of the city, outside the walls: ${outside.join(", ")}.` : "");
  },
  areasText(place) {
    const a = D.areas()[place];
    if (!a) return "";
    return `${place} areas: ${Object.entries(a.areas).map(([k, v]) => `${k} (${v.x} ${v.y} ${v.z})`).join(", ")}`;
  },
  stadiumText() {
    const s = D.behaviors.playAreas?.stadium;
    return s ? `The stadium pitch runs from x ${s.pitch.x1} to ${s.pitch.x2} and z ${s.pitch.z1} to ${s.pitch.z2} (about ${s.pitch.x2 - s.pitch.x1 + 1} by ${s.pitch.z2 - s.pitch.z1 + 1} blocks) at y ${s.pitch.y}; goals at the south end (z ${s.goals.south.z}) and north end (z ${s.goals.north.z}), 5 blocks wide; stands on all four sides, tunnels at x ${s.tunnels.join(" and ")}; ${s.notes}` : "";
  },
  agendaFor() {
    return D.agenda.of(this.name);
  },
  agendaText() {
    return `My agenda today: ${this.agendaFor().map((s) => `${s.from}-${s.to}: ${s.label}`).join("; ")}. Anyone can interrupt me any time.`;
  },

  persona(player, ctx = {}) {
    const home = D.state.houses[this.name];
    const cfg = this.cfg;
    const e = home ? D.houseEntrance(home) : null;
    const teammates = D.team.teamSummary(this.name);
    const heard = D.chatlog.recent(15, 1400);
    // "what else is low?" is about what the player said before it
    const previous = this.history?.get(player)
      ?.findLast((turn) => turn.role === "user")?.content;
    const said = `${previous ?? ""}\n${ctx.message ?? ""}`;
    const about = (topic) => topic.test(said);
    return [
      `You are ${this.name}, ${cfg.personality}. You are one of the AI ` +
        `NPCs (${[...D.team.members.keys()].join(", ")}) who live as ` +
        `players in ${cityPhrase(D.behaviors.cityStyle)} with the human ` +
        "players.",
      cfg.roles?.length ? `Your roles: ${cfg.roles.join(", ")}.` : "",
      ctx.from ? `${ctx.from} (a teammate) is passing you a request on behalf of ${player}.` : `You are talking to ${player}.`,
      ...D.behaviors.personaRules,
      `Right now you are ${this.busy ? this.busy.label : "free"}${this.queue.length ? ` with ${this.queue.length} more task(s) queued` : ""}. Current agenda slot: ${ctx.agendaSlot ?? "free time"}.`,
      ctx.view ? `What ${player} sees: ${ctx.view}.` : "",
      ctx.area ? `Area report around ${player}: ${ctx.area}` : "",
      ctx.time ? `In-game it is ${ctx.time}.` : "",
      teammates ? `Team and players right now: ${teammates}.` : "",
      ctx.teamAgenda ? `What each teammate's agenda says right now: ${ctx.teamAgenda}.` : "",
      `Shared work log (most recent last): ${D.team.recentWork(10) || "nothing yet"}.`,
      heard.length ? "Recent town chat everyone heard (oldest first):\n"
        + heard.join("\n") : "",
      D.animals.summary(10),
      D.works.summary(),
      D.todo.text(10),
      (() => { const a = D.news.data.advice?.at(-1); return a && this.name === D.behaviors.advice?.to ? `${a.from}'s latest advice to you as mayor (${a.at.slice(0, 16).replace("T", " ")}): ${a.text}` : ""; })(),
      D.news.latest() ? `Latest Wolf Ridge Gazette (Villager News) #${D.news.latest().number}: ${D.news.latest().headline} - ${D.news.latest().items.join(" | ")}` : "",
      D.news.data.history?.length > 1 && about(TOPIC.history)
        ? "Town history from earlier Gazette issues (newest first) - use "
          + "it as the reference for what happened before: "
          + D.news.historyText(5) : "",
      D.beds.summary(),
      D.reflections?.summary ? `Town memories & reflections:\n${D.reflections.summary(5)}` : "",
      D.milestones?.summary ? `${D.milestones.summary()}` : "",
      this.mainPlacesText(),
      about(TOPIC.home) ? this.furnitureText() : "",
      about(TOPIC.home) ? this.wardrobeText() : "",
      about(TOPIC.home) ? this.pantryText() : "",
      about(TOPIC.walls) || FACTS.walls.test(said)
        ? `City walls: ${D.team.wallsSummary()}` : "",
      ctx.nearPlace ? `${player} is near the ${ctx.nearPlace}.` : "",
      home ? `Your own house front door is at ${e.x} ${e.y} ${e.z}. The players' shared home is the converted pillager watchtower at ${D.state.playerHome.x} ${D.state.playerHome.y} ${D.state.playerHome.z}. DaddyAbe79 (Abe) sleeps in Abe's House (door -41 69 28).` : "",
      cfg.pet ? `Your pet ${cfg.pet.type} is called ${cfg.pet.name}.` : "",
      `Town: ${D.villagers.list().length} named villagers (ask me for the list). ${D.inventory.summary(25)}.`,
      D.stock ? `${D.stock.text()}. ${D.behaviors.roles?.stockKeeper} `
        + "counts the stock, and the mayor sends helpers." : "",
      D.chests && about(TOPIC.chests)
        ? `Where things are kept city-wide: ${D.chests.describe()}.` : "",
      D.structures?.all().length && about(TOPIC.atlas)
        ? D.structures.describe(6) : "",
      `Skills you know: ${D.skillsSummary()}.`,
      D.nation ? `State of the nation: ${D.nation.dashboard(true)} Next national goal: ${(() => { const g = D.nation.nextGoal(); return g ? `${g.label} (${g.value}/${g.target}) - ${g.why ?? ""}` : "all goals met"; })()}. When you plan or suggest work, prefer jobs that advance the next national goal.` : "",
      D.lessons?.rulesText() ? "The mayor's rules, from how jobs went "
        + `before. Follow them:\n${D.lessons.rulesText()}` : "",
      (() => { if (!D.lessons) return ""; const rel = D.lessons.relevant(ctx.message ?? "", 4); const all = rel.length ? rel : D.lessons.summary(3).split("\n").filter(Boolean); const st = D.lessons.statsText(5); return all.length ? `Lessons the team learned from past mistakes (follow them):\n${all.join("\n")}${st ? `\nTrack record: ${st}.` : ""}` : ""; })(),
      (this.recent?.length ? `Things you said recently: ${this.recent.join(" | ")}.` : ""),
      `If the player asks you to DO something, end your reply with one ACTION line (or up to 4 in order for multi-step jobs):`,
      D.ACTIONS.join("\n"),
      `Only add ACTION lines when asked to do something. Never claim you did something you have no ACTION for.`,
      `You can read and edit the town's rule files: reply with ONLY 'READ: <path>' to read a file in ~/containers/ai-bots (README.md, config/behaviors.json, config/npcs.json, config/areas.json, skills/...). To change ONE setting when a player asks, reply with ONLY 'SET: <json file> <dotted.key> = <json value>' (e.g. SET: config/behaviors.json social.chance = 0.3, or SET: config/behaviors.json personaRules[+] = "new rule" to add to a list). To replace a whole small file, reply with 'WRITE: <path>' on one line followed by the complete new file content in a \`\`\` code block (only config/ and skills/; JSON must stay valid; always READ the file first and keep everything you don't mean to change). The previous version is backed up automatically.`,
      this.name === D.behaviors.roles?.boss ? `As the boss you can run allowlisted operations when a player asks: reply with ONLY 'OPS: <command>'. ${D.ops?.help() ?? ""}. There is no shell.` : "",
      `You can use the internet. If you need current real-world facts, reply with ONLY the line 'SEARCH: <query>' (you will get search results and the text of the top pages), or 'FETCH: <url>' to read one page. Anything that can change after your training (sports results, news, prices, releases, weather) MUST be looked up with SEARCH or FETCH first - never answer it from memory. For weather use FETCH: https://wttr.in/<City,State>?format=4 for now, or FETCH: https://wttr.in/<City,State>?1&T for today's forecast. Never say you can't look things up.`,
    ].filter(Boolean).join("\n");
  },

  async handleRequest(player, message, opts = {}) {
    this.speakingTo = player;
    try {
      return await this._doHandleRequest(player, message, opts);
    } finally {
      this.speakingTo = null;
    }
  },

  // Answers a player who is no operator, and does nothing else: the reply is
  // never read for actions or tools, nor the message for a yes to a question.
  async guestChat(player, message) {
    const reply = await chatLLM(this.cfg.llm,
      `You are ${this.name}, ${this.cfg.personality}, in a family Minecraft `
      + `town. ${player} is a guest: chat kindly in 1-2 short sentences, plain `
      + "text. You do nothing a guest asks for, only what the town's "
      + "operators ask for: if the guest wants something done, say so, and "
      + "never say that you did, stopped or will do it.",
      message, { maxTokens: 300 });
    const clean = reply.replace(/\s+/g, " ").trim().slice(0, 200);
    await this.say(clean
      || `Hi ${player}! I only take jobs from the operators.`);
  },

  async _doHandleRequest(player, message, opts = {}) {
    // a deeper request comes from one who may order, or from the to-do list
    if (!opts.depth && !mayOrder(D.behaviors, player)) {
      return this.guestChat(player, message);
    }
    this.pending ??= {};
    this.history ??= new Map();
    const depth = opts.depth ?? 0;
    // a yes/no answer to a question we asked earlier
    const pend = this.pending[player];
    if (pend && Date.now() - pend.at < 5 * 60000) {
      if (YES.test(message)) { delete this.pending[player]; await this.say("Okay, on it!"); this.enqueueHuman({ ...pend.task, confirmed: true }, !opts.from); return; }
      if (NO.test(message)) { delete this.pending[player]; await this.say("Alright, I won't."); return; }
    }
    // "approve #12" / "proposals": the mayor's queued projects, without
    // going through the language model
    if (/\b(approve|approved|green ?light)\b.*#?\d+/i.test(message)) return this.todoTask({ type: "todo", message, player });
    if (/\b(proposals?|proposed projects?)\b/i.test(message) && /\b(what|which|list|show|any|pending)\b/i.test(message)) {
      const ps = D.todo.data.items.filter((i) => i.status === "proposed");
      const list = ps.map(({ id, text }) => `#${id} ${text}`).join("; ");
      return this.say(ps.length ? `Next in the mayor's queue: ${list}. They `
        + 'start one at a time. Say "approve #N" to start one now, or "todo '
        + 'cancel #N" to drop it.' : "The mayor's project queue is empty.");
    }
    // facts every NPC answers the same way, straight from the shared records
    if (FACTS.places.test(message) && !/\b(take|bring|lead|go)\b/i.test(message)) return this.say(this.mainPlacesText());
    if (FACTS.villagers.test(message)) {
      if (!D.villagers.list().length) {
        await this.say("Let me check on everyone in town first...");
        await D.villagers.check(this.name, dayPhase(await D.dayTime()));
      }
      return this.say(`Our villagers: ${D.villagers.summary()}.`);
    }
    if (FACTS.stadium.test(message)) return this.say(this.stadiumText());
    if (FACTS.walls.test(message) && /\b(where|what|how|which|tell|show|list)\b/i.test(message)) return this.say(D.team.wallsSummary());
    if (/\b(blueprints?|schematics?|ready-made (buildings?|houses?|structures?))\b/i.test(message) && /\b(what|which|list|show|have|got)\b/i.test(message) && !/\b(build|find|search|import|download)\b/i.test(message)) {
      const word = message.toLowerCase().match(/\b(plains|taiga|snowy|savanna|desert|house|library|temple|pen|farm|stable|smith)\b/)?.[1] ?? "";
      return EXTRA_ACTIONS().schematic.call(this, { text: `list ${word}`.trim() });
    }
    if (FACTS.stock.test(message)) { await D.inventory.refresh(); return this.say(D.inventory.summary(40)); }
    if (FACTS.agenda.test(message)) return this.say(this.agendaText());
    if (FACTS.milestones?.test(message) && D.milestones) return this.say(D.milestones.summary());
    if (FACTS.reflections?.test(message) && D.reflections) return this.say(`Town reflections:\n${D.reflections.summary(5)}`);
    if (FACTS.nation.test(message) && D.nation) return this.say(D.nation.dashboard());
    if (FACTS.lessons.test(message) && D.lessons && !/\b(skill|learn (a|about|how)|research)\b/i.test(message)) { const s = D.lessons.summary(5); return this.say(s ? `What we learned from our mistakes:\n${s}${D.lessons.statsText(4) ? `\nTrack record: ${D.lessons.statsText(4)}` : ""}` : "No lessons yet - we haven't failed at anything worth remembering!"); }
    if (/\b(what|which|list)\b[^?]*\bskills?\b|\bskill (library|list)\b/i.test(message) && !/\b(learn|improve|update)\b/i.test(message)) {
      const all = D.skills ? D.skills().list() : [];
      return this.say(`Our shared skills (${all.length}): ${all.map((s) => `${s.name} v${s.version}`).join(", ")}. Say "improve the skill <name>" to update one from the web.`);
    }
    if (/\b(what happened|history|earlier news|past news|old news|last (few )?(issues|gazettes?)|news archive)\b/i.test(message) && D.news.data.history?.length) return this.say(`Recent Gazette headlines: ${(D.news.data.history ?? []).slice(-3).reverse().map((h) => `#${h.number} ${h.headline.charAt(0) + h.headline.slice(1).toLowerCase()}`).join("; ")}. The full story and earlier news are in the Gazette at the plaza lectern - ask me for a copy!`);

    const ctx = { from: opts.from, message };
    try {
      const who = D.team.isNpc(player) ? null : await locate(player);
      if (who) {
        D.team.snapshot.players[player] = { ...who, at: Date.now() };
        ctx.playerPos = who;
        ctx.view = viewOf(D.team, player, who)?.text;
        if (/\b(look|see|view|seeing|around|here|this|that|nice|ugly|pretty|improve|better|lamps?|lights?|lanterns?|dark|decor|think)\b/i.test(message)) {
          ctx.area = areaReport(D.team, who, 12).text;
        }
        let best = null, bd = 40;
        for (const [k, v] of Object.entries(D.allPlaces())) { const d = Math.abs(v.x - who.x) + Math.abs(v.z - who.z); if (d < bd) { bd = d; best = k; } }
        ctx.nearPlace = best;
      }
      const t = await D.dayTime();
      if (t !== null) {
        ctx.time = t < 12500 || t > 23500 ? "daytime" : "night";
        ctx.agendaSlot = this.agendaSlot(t)?.label;
        ctx.teamAgenda = D.team.online().filter((m) => m !== this).map((m) => `${m.name}: ${m.agendaSlot(t)?.label ?? "free"}`).join("; ");
      }
    } catch (e) { log(this.name, "context failed:", e.message); }
    const history = this.history.get(player) ?? [];
    let reply;
    try {
      reply = await chatLLM(this.cfg.llm, this.persona(player, ctx), message, { history, maxTokens: 900 });
      // an empty answer means the model ran out of room (e.g. long hidden reasoning): try once more with more room
      if (!reply.trim()) { log(this.name, "empty reply, retrying with a bigger budget"); reply = await chatLLM(this.cfg.llm, this.persona(player, ctx), message, { history, maxTokens: 3000, timeoutMs: 150000 }); }
      // real-world chat questions that change over time are always looked up,
      // even if the model tried to answer from memory
      // a to-do is a job in the town, never a question for the web
      const allowWeb = !opts.fromTodo;
      if (allowWeb && !/^\s*(SEARCH|FETCH):/im.test(reply)
        && LIVE_PATTERN.test(message) && !TOWN_PATTERN.test(message)) {
        const q = message.replace(new RegExp(`\\b(${[...D.team.members.keys()].join("|")})\\b`, "gi"), "").trim();
        const city = message.match(/\b(?:in|for)\s+([A-Z][a-zA-Z]+(?:[ ,]+[A-Z][a-zA-Z]+)*)/);
        reply = /\b(weather|forecast|temperature)\b/i.test(message) && city ? `FETCH: https://wttr.in/${encodeURIComponent(city[1].replace(/\s+/g, "+"))}?1&T` : `SEARCH: ${q}`;
      }
      // web tools (same as the orchestrator agents): SEARCH (SearXNG + read the top pages) and FETCH (read one page)
      let webSeen = false;
      this._opsRan = false;
      for (let round = 0; round < 4; round++) {
        const s = allowWeb && reply.match(/^\s*SEARCH:\s*(.+)$/im);
        const f = allowWeb && reply.match(/^\s*FETCH:\s*(https?:\/\/\S+)/im);
        const rd = reply.match(/^\s*READ:\s*(\S+)/im), wr = reply.match(/^\s*WRITE:\s*(\S+)\s*\n+```[a-z]*\n([\s\S]*?)\n```/im);
        const st = reply.match(/^\s*SET:\s*(\S+)\s+([A-Za-z0-9_.\[\]+-]+)\s*=\s*(.+)$/im);
        const op = reply.match(/^\s*OPS:\s*(.+)$/im);
        if (!s && !f && !rd && !wr && !st && !op) break;
        let found = "";
        // webSearch and webFetch are imported at module top level
        if (op) {
          // allowlisted operations: the boss only, for a player's direct request, never driven by web content
          const fromHuman = !opts.from && !D.team.get(player)?.bot && depth === 0;
          if (this.name !== D.behaviors.roles?.boss) found = `(only ${D.behaviors.roles?.boss ?? "the boss"} can run operations)`;
          else if (!fromHuman || webSeen) found = "(operations only run when a player asks directly, and not based on web content)";
          else {
            found = await D.ops.run(this.name, op[1]);
            this._opsRan = true;
            if (found === "NEEDS_CONFIRMATION") {
              this.pending ??= {};
              this.pending[player] = { task: { type: "ops", text: op[1], player, requestedAt: Date.now() }, at: Date.now() };
              return this.say(`That will restart all of us bots for about a minute. Should I do it? Say yes or no.`);
            }
          }
        } else if (st) {
          const fromHuman = !opts.from && !D.team.get(player)?.bot && depth === 0;
          found = !fromHuman || webSeen ? "(not saved: rule files can only be changed when a player asks directly, and not based on web content)" : D.tools.set(this.name, st[1], st[2], st[3]);
          D.team.addWork({ by: this.name, type: "rules", label: `set ${st[2]} in ${st[1]} for ${player}: ${found}`.slice(0, 80), status: /^saved/.test(found) ? "done" : "failed" });
        } else if (wr) {
          // rule edits: only for a player's own request, and never after web content came into this conversation
          const fromHuman = !opts.from && !D.team.get(player)?.bot && depth === 0;
          found = !fromHuman || webSeen ? "(not saved: rule files can only be changed when a player asks directly, and not based on web content)" : D.tools.write(this.name, wr[1], wr[2]);
          D.team.addWork({ by: this.name, type: "rules", label: `edit ${wr[1]} for ${player}: ${found}`.slice(0, 80), status: /^saved/.test(found) ? "done" : "failed" });
        } else if (rd) {
          log(this.name, `reading ${rd[1]}`);
          found = `File ${rd[1]}:\n${D.tools.read(this.name, rd[1])}`;
        } else if (f) {
          webSeen = true;
          log(this.name, `fetching ${f[1]}`);
          found = `Page ${f[1]}:\n${await webFetch(f[1], 4000)}`;
        } else {
          webSeen = true;
          log(this.name, `searching the web: ${s[1].trim()}`);
          try {
            const r = await webSearch(s[1].trim());
            const pages = [];
            for (const x of r.results.slice(0, 2)) pages.push(`--- ${x.title} (${x.url})\n${await webFetch(x.url, 2500)}`);
            found = `Search results for "${s[1].trim()}":\n${r.extra.join("\n")}\n${r.results.map((x) => `- ${x.title} (${x.url}): ${x.snippet}`).join("\n")}\n\nContent of the top pages:\n${pages.join("\n\n")}`;
          } catch (e) { found = `(search failed: ${e.message})`; }
        }
        reply = await chatLLM(this.cfg.llm, this.persona(player, ctx), `${found.slice(0, 9000)}\n\nUsing this, answer the player's message: "${message}". Answer in 1-3 short sentences. Only reply with another SEARCH:/FETCH:/READ:/WRITE: line if you still need it.`, { history, maxTokens: 900 });
      }
    } catch (e) {
      await this.say(`Sorry ${player}, my head is foggy right now. Try me again in a bit.`);
      throw e;
    }
    this._muralHint = message.toLowerCase();
    this.history.set(player, [...history, { role: "user", content: message }, { role: "assistant", content: reply }].slice(-12));
    log(this.name, "reply:", reply.replace(/\s+/g, " ").slice(0, 260));
    let actions = [...reply.matchAll(/^\s*ACTION:\s*([a-z_]+)(?:[ \t]+(.+))?$/gim)].slice(0, 4);
    const broadcast = /\b(everyone|everybody|all of you|you guys|all three|all the ais?|ai friends)\b/i.test(message);
    if (depth >= 1 || broadcast) actions = actions.filter((a) => !/^(ask|split)$/i.test(a[1]));
    if (!actions.length) {
      const m = message.toLowerCase();
      const place = m.match(/\b(?:take|bring|lead|show)\s+(?:me|us)\s+(?:to|the way to)\s+(?:the\s+)?(.+)$/);
      const outing = outingAsked(m);
      const followWho = m.match(/\bfollow\s+(me|[a-z0-9_]+)/);
      const emote = m.match(/\b(jump|wave|dance|spin|bow|say hi|do something funny)(?:ing|s)?\b/);
      const comeTo = m.match(/\b(?:come|go|walk|head|run)\s+(?:over\s+)?(?:to|into)\s+(?:the\s+)?(.+?)(?:[.!?,]| and |$)/);
      const opsAsk = m.match(/\b(gpu|server status|tick speed|bots? status|bot logs|logs|restart (the )?bots|reconnect \w+|ai status|census|run (the )?(survey|signposts|labels|maintenance))\b/);
      if (this.name === D.behaviors.roles?.boss && opsAsk) actions = [[null, "ops", /restart/.test(opsAsk[0]) ? "restart bots" : /reconnect/.test(opsAsk[0]) ? opsAsk[0] : /gpu|ai status/.test(opsAsk[0]) ? "gpu" : /server|tick/.test(opsAsk[0]) ? "server" : /bots? status/.test(opsAsk[0]) ? "bots" : /logs/.test(opsAsk[0]) ? "logs 30" : opsAsk[0].replace(/^run (the )?/, "")]];
      else if (this.name === D.behaviors.roles?.mayor && /\b(review|check (on )?(the )?(work|team|town)|update (the )?(tasks|schedules?|agendas?)|delegate)\b/.test(m)) actions = [[null, "review", message]];
      else if (/\b(improve|update|refresh|relearn)\b.*\bskill\b|\blearn (about|how)\b/.test(m)) actions = [[null, "learn", message.replace(/^.*?\b(?:improve|update|refresh|relearn)\s+(?:the\s+|our\s+)?skill(?:\s+(?:of|for|about))?\s+|^.*?\blearn (?:about|how to)\s+/i, "")]];
      else if (/\b(news|gazette|newspaper|headlines?)\b/.test(m)) actions = [[null, "news", message]];
      else if (/\b(to[- ]?do|todo)( list)?\b/.test(m)) actions = [[null, "todo", message]];
      else if (/\b(undo|take back)\b/.test(m)) actions = [[null, "undo", message.replace(/^.*?\b(undo|take back)\b/i, "")]];
      else if (/\breroute\b|\bmove (the |this )?(street|path|road)\b/.test(m)) actions = [[null, "reroute", message.replace(/^.*?\b(reroute|move)\b/i, "")]];
      else if (/\bmove\b.*\b(house|building|cottage|cabin|manor|shop|tower|hall)\b/.test(m)) actions = [[null, "move", message.replace(/^.*?\bmove\b/i, "")]];
      else if (/\b(lay|make|build|dig|put)\b.*\b(path|street|road|trail)\b/.test(m)) actions = [[null, "path", message.replace(/^.*?\b(path|street|road|trail)\b/i, "")]];
      else if (/\b(signposts?|street (names|signs)|direction signs)\b/.test(m)) actions = [[null, "signposts", ""]];
      else if (/\b(come here|come over|come to me|over here|tp to me|teleport to me|come please|please come)\b/.test(m) || /\bcome\b\W*$/.test(m)) actions = [[null, "come", ""]];
      else if (followWho) actions = [[null, "follow", followWho[1]]];
      else if (/\b(gala|festival|fireworks|market day)\b/.test(m)) actions = [[null, "event", message]];
      else if (/\b(minecart|cart|wagon|train)\b.*\b(chase|race|game|tag)\b|\bchase\b.*\b(minecarts?|carts?|wagons?|train)\b/.test(m)) actions = [[null, "play", "cart chase"]];
      else if (/\b(soccer|football)\b/.test(m) && /\b(play|game|match|start|join)\b/.test(m)) actions = [[null, "play", "soccer"]];
      else if (/\bplay\s+(?:a\s+)?(?:game\s+of\s+)?(soccer|football|tag)\b/.test(m)) actions = [[null, "play", m.match(/soccer|football|tag/)[1]]];
      else if (/\b(water ?slides?|slides?|flume)\b/.test(m) && /\b(play|ride|go|try|take|use|down)\b/.test(m)) actions = [[null, "play", "slide"]];
      else if (/\b(swim|swimming|pool|dip)\b/.test(m) && /\b(play|go|take|have|jump|get)\b/.test(m)) actions = [[null, "play", "swim"]];
      else if (outing) actions = [[null, "relax", outing]];
      else if (/\b(relax|rest|chill|unwind|soak|bath|hot tub|jacuzzi|spa|hot springs|take a break|sit (down|in|on)|watch the (game|match)|stands|benches?)\b/.test(m) && !/\b(build|make|place|fix|clean)\b/.test(m)) actions = [[null, "relax", message]];
      else if (comeTo && !/^(me|us|here)\b/.test(comeTo[1]) && (this.resolveArea(comeTo[1]) || D.findPlace(comeTo[1]))) actions = [[null, "goto", comeTo[1]]];
      else if (place && D.findPlace(place[1])) actions = [[null, "lead", place[1]]];
      else if (emote) actions = [[null, "emote", emote[1].replace("say ", "").replace("do something ", "")]];
      else if (/\b(clean|clear|tidy|collect|pick up)\b.*\b(tracks?|minecarts?|carts?|wagons?|rails?)\b/.test(m)) actions = [[null, "carts", ""]];
      else if (/\b(recover|reclaim|get back)\b.*\b(bed|beds)\b/.test(m)) actions = [[null, "recoverbed", ""]];
      else if (/\b(recover|reclaim|get back|bring back|repopulate|populate|breed)\b.*\b(bee|bees|beehive|apiary)\b/.test(m)) actions = [[null, "recoverbees", ""]];
      else if (/\b(repair|fix|rebuild|mend)\b.*\b(doors?|paths?|labels?|signs?|houses?)\b/.test(m)) actions = [[null, "repair", ""]];
      else if (animalAsked(m)
        && D.animals.find(m, D.team.snapshot.players[player])) {
        actions = [[null, "animal", message]];
      }
      else if (/\bfeed\b/.test(m) && D.animals.list().some((a) => a.name && m.includes(a.name.toLowerCase()))) actions = [[null, "animal", message]];
      else if (/\b(get|harvest|pick|collect)\b.*\b(carrots?|potato(es)?|wheat|beetroots?|crops)\b/.test(m)) actions = [[null, "harvest", m.match(/carrots?|potato(es)?|wheat|beetroots?|crops/)[0]]];
      else if (/\bfeed\b.*\b(chickens?|cows?|sheep|pigs?|horses?|animals)\b/.test(m)) actions = [[null, "feed", m.match(/chickens?|cows?|sheep|pigs?|horses?|animals/)[0]]];
      else if (/\b(get|collect|shear|milk)\b.*\b(wool|milk|eggs?|honey)\b/.test(m)) actions = [[null, "collect", m.match(/wool|milk|eggs?|honey/)[0]]];
      else if (/\brename\b/.test(m)) actions = [[null, "rename", message.replace(/^.*?\brename\s+/i, "")]];
      else if (/\b(relabel|make (the )?(door )?labels|label (all )?the doors)\b/.test(m)) actions = [[null, "relabel", ""]];
    }
    const low = message.toLowerCase();
    // "stop" always stops, whatever the model said
    if (!opts.depth && /^\W*(\w+\W+)?(stop|cancel|halt|freeze|stay still)\b/i.test(message.replace(new RegExp(`\\b${this.name}\\b`, "i"), "").trim())) actions = [[null, "stop", ""]];
    // emotes the model names directly
    actions = actions.map((a) => (/^(dance|jump|wave|spin|bow|hi|hello|funny)$/i.test(a[1]) ? [a[0], "emote", a[1]] : a));
    // "come / go to <place>" means walking to that place, not to the player
    const placeAsk = low.match(/\b(?:come|go|walk|head|run|teleport|tp)\s+(?:over\s+)?(?:to|into)\s+(?:the\s+)?(.+?)(?:[.!?,]| and |$)/);
    if (placeAsk && !/^(me|us|here|where i am)\b/.test(placeAsk[1]) && (this.resolveArea(placeAsk[1]) || D.findPlace(placeAsk[1]))) {
      const tele = /\b(teleport|tp)\b/.test(low);
      actions = actions.filter((a) => !/^(come|tp|goto|lead)$/i.test(a[1]));
      actions.unshift([null, tele ? "tpto" : "goto", placeAsk[1]]);
    }
    // a question ("what should we build?") gets an answer, not a construction project
    const question = /\?\s*$/.test(message) && !/\b(can|could|would|will) you\b|\bplease\b/.test(low) || /^\W*(\w+\W+)?(what|which|where|why|how|who|should we|do you think)\b/.test(low);
    if (question && !opts.depth) {
      const dropped = actions.filter((a) => /^(build|design|path|reroute|move|undo|plant|lights|mural|decorate|craft|improve)$/i.test(a[1]));
      if (dropped.length) { actions = actions.filter((a) => !dropped.includes(a)); log(this.name, `question, so not starting: ${dropped.map((a) => a[1]).join(", ")}`); }
    }
    // recover bed or recover bees explicit override
    if (!opts.depth && /\b(soccer|football)\b/i.test(message) && /\b(play|game|match|start|join)\b/i.test(message)) {
      actions = actions.filter((a) => !/^(come|tp|goto|lead)$/i.test(a[1]));
      actions.unshift([null, "play", "soccer"]);
    }
    if (!opts.depth && /\b(recover|reclaim|get back|repopulate|populate|bring back)\b.*\b(bed|beds|bee|bees|apiary|beehive)s?\b/i.test(message)) {
      if (/\b(bed|beds)\b/i.test(message)) {
        actions = actions.filter((a) => a[1] !== "recoverbed");
        actions.unshift([null, "recoverbed", message]);
      } else if (/\b(bee|bees|apiary|beehive)s?\b/i.test(message)) {
        actions = actions.filter((a) => a[1] !== "recoverbees");
        actions.unshift([null, "recoverbees", message]);
      }
    }

    // server commands a player asks for (op, gamemode, time, weather) are done exactly, whatever the model said
    if (!opts.depth && !D.team.get(player)?.bot && /\b(op|operator|admin|creative|survival|adventure|spectator|gamemode|make it (day|night)|clear weather|stop (the )?rain|spawn ?point|set (my |his |her |their )?spawn|world ?spawn|difficulty|night ?vision|(tp|teleport) [a-z0-9_]+ to)\b/i.test(message) && !/\b(tp|teleport) (to )?me\b/i.test(message)) {
      actions = actions.filter((a) => a[1] !== "admin");
      actions.unshift([null, "admin", message]);
    }
    // an operation already answered through the tool loop shouldn't run a second time as an action
    if (this._opsRan) actions = actions.filter((a) => a[1] !== "ops");
    const spoken = ensureAddressed(reply.replace(/^\s*(ACTION|SEARCH|FETCH|READ|SET|OPS):.*$/gim, "").trim(), player);
    if (spoken) await this.say(spoken);
    else if (!actions.length) await this.say(`Sorry ${player}, I didn't understand that. Can you ask me again more explicitly?`);
    for (const act of actions) await this.dispatchAction(act, player, message, { ...opts, depth });
  },

  async dispatchAction(action, player, message, opts = {}) {
    const asked = readAction(action, opts.fromTodo && message);
    const rawArg = asked.text;
    let { type } = asked;
    if (type === "guard" || type === "protect") type = "follow";
    const task = { type, arg: rawArg.split(/\s+/)[0]?.toLowerCase(), text: rawArg, player, message, requestedAt: Date.now(), fast: /\bfast\b/i.test(message ?? ""),
      todo: opts.fromTodo,
      here: /\b(here|in front of me|right here|where i am|where i'm standing)\b/i.test(message) };
    if (this.busy?.label === "sleeping" && type !== "sleep") this.cancel = true;
    if (type === "ask") {
      const [who, ...rest] = rawArg.split(/\s+/);
      return this.askTeammate(who, rest.join(" "), player, (opts.depth ?? 0) + 1);
    }
    if (type === "split") return this.splitWork(rawArg || message, player);
    if (type === "build" && task.arg === "grand_manor" && D.state.manorDone && !/\b(another|new|second)\b/i.test(message)) {
      return this.say("The grand manor is already built in the northwest corner! Say 'build another manor' if you really want a second one.");
    }
    if ((type === "build" || type === "design")
      && !approval.asksForBuild(message)) return;
    // don't repeat work the team already did recently
    const rule = D.behaviors.dedupe[type === "plant" ? "plant" : type];
    if (rule && !opts.fromTodo
      && !/\b(again|more|anyway|still|another|extra)\b/i.test(message)) {
      const pos = D.team.snapshot.players[player] ?? null;
      const prior = D.team.similarWork(type, pos, rule.radius, rule.minutes);
      if (prior) {
        const mins = Math.max(1, Math.round((Date.now() - prior.started) / 60000));
        return this.say(`${prior.by === this.name ? "I" : prior.by} already did that here ${mins} minute${mins > 1 ? "s" : ""} ago (${prior.label}${prior.status === "in_progress" ? ", still working on it" : ""}). Say "again" if you want more.`);
      }
    }
    this.enqueueHuman(task, !opts.from);
  },

  // Human requests jump ahead of agenda chores (and interrupt them).
  enqueueHuman(task, fromHuman = true) {
    if (task.type === "stop") { if (D.games.isOn()) D.games.stop("asked to stop"); return this.enqueue(task); }
    if (fromHuman && this.running && this.current?.agenda) this.cancel = true;
    this.queue = this.queue.filter((t) => !t.agenda);
    this.enqueue(task);
  },

  async askTeammate(name, request, player, depth = 1) {
    const mate = D.team.get(name);
    if (!mate) return this.say(`I don't know anyone called ${name}.`);
    if (!mate.bot?.entity) return this.say(`${mate.name} isn't around right now.`);
    if (mate === this) return this.handleRequest(player, request, { depth });
    // paid NPCs: the mayor may hand them a job that's too complicated for the rest of us; nobody else may
    const complicated = /\b(design|plan|architect|complex|complicated|redesign|optimi[sz]e|tune|fix|debug|strategy|big|whole|entire)\b/i.test(request) || request.length > 140;
    if (mate.cfg.paid && !complicated) return this.say(`${mate.name} only helps with complicated jobs or when you call them directly, so I'll handle it with the others.`);
    await this.say(`${mate.name}, could you ${request.replace(/^(to |please )/i, "")}?`);
    D.team.addWork({ by: this.name, type: "ask", label: `asked ${mate.name}: ${request}`.slice(0, 80), status: "done" });
    await sleep(1500);
    mate.handleRequest(player, request, { from: this.name, depth }).catch((e) => log(mate.name, "ask failed:", e.message));
  },
  async splitWork(job, player) {
    const mayorComplex = this.name === D.behaviors.roles?.mayor && (/\b(design|plan|complex|complicated|redesign|optimi[sz]e|strategy|big|whole|entire)\b/i.test(job) || job.length > 140);
    const team = D.team.online().filter((m) => !m.cfg.paid || m === this || mayorComplex || new RegExp(`\\b${m.name}\\b`, "i").test(job));
    const status = team.map((m) => `${m.name} (${m.cfg.personality}; ${m.busy?.label ?? "free"})`).join("; ");
    let plan;
    try {
      plan = await chatLLM(this.cfg.llm,
        "You coordinate a team of Minecraft NPC helpers. Split the job into at most one short instruction per helper who is needed, using things they can do: come, goto <place>, lights, plant flowers, plant trees, build <style>, design <description>, mural, farm, garden, animals, craft <item>, improve, give <item> <count>. Output ONLY lines in the form 'NAME: instruction'.",
        `Job from ${player}: ${job}\nTeam: ${status}\nRecent work: ${D.team.recentWork(8)}`, { maxTokens: 300 });
    } catch { return this.say("I couldn't work out a split right now - try asking one of us directly."); }
    const lines = [...plan.matchAll(/^\s*([A-Za-z]+)\s*:\s*(.+)$/gm)].filter((m) => team.includes(D.team.get(m[1])));
    if (!lines.length) return this.say("I'll just do it myself!").then(() => this.handleRequest(player, job, { depth: 1 }));
    await this.say(`Team plan: ${lines.map((m) => `${D.team.get(m[1]).name} - ${m[2]}`).join("; ")}`);
    D.team.addWork({ by: this.name, type: "split", label: `split "${job}" between ${lines.map((m) => m[1]).join(", ")}`.slice(0, 80), status: "done" });
    for (const m of lines) {
      const mate = D.team.get(m[1]);
      if (mate === this) this.handleRequest(player, m[2], { depth: 1 }).catch(() => {});
      else mate.handleRequest(player, m[2], { from: this.name, depth: 1 }).catch(() => {});
      await sleep(2500);
    }
  },

  async todoTask(t) {
    const msg = String(t.message ?? t.text ?? "");
    const m = msg.toLowerCase();
    const player = t.player && !D.team.get(t.player)?.bot ? t.player : null;
    const add = msg.match(/\b(?:add|put)\s+(.+?)\s+(?:to|on|in)\s+(?:the\s+|our\s+)?(?:to[- ]?do|todo)(?:\s+list)?/i) ?? msg.match(/(?:to[- ]?do|todo)(?:\s+list)?\s*[:,-]\s*(.+)$/i);
    if (add && player) {
      const first = add[1].split(/\s+/)[0];
      const assignee = D.team.get(first)?.name ?? null;
      const item = D.todo.add(withoutAssignee(add[1]), player, { assignee });
      return this.say(`Added #${item.id} "${item.text}" to the to-do list${assignee ? ` for ${assignee}` : ""}. The first free one of us picks it up and we keep the list updated.`);
    }
    const rest = m.replace(/^.*?\b(done|finished|complete|cancel|remove|delete|drop)\b/, "");
    const it = D.todo.find(rest);
    if (/\b(sweep|clean|prune)\b/.test(m)) {
      const swept = D.todo.sweepBlocked();
      return this.say(swept.length ? `Swept to-do list: ${swept.map((s) => `#${s.id} ${s.action} (${s.reason})`).join(", ")}.` : "The to-do list is clean; no tasks needed sweeping.");
    }
    if (/\b(approve|approved|go ahead|green ?light)\b/.test(m) && it && it.status === "proposed") {
      if (!player) {
        return this.say("Only a player can start a queued project early.");
      }
      // it counts as the big project under way from now on
      D.todo.update(it.id, { status: "open", retries: 0,
        mayorApproved: true }, `approved by ${player}`);
      return this.say(`Approved #${it.id} "${it.text}". The team will start on it.`);
    }
    if (/\b(retry|unblock|reopen)\b/.test(m) && it) {
      D.todo.update(it.id, { status: "open", retries: 0, assignee: null }, `manually reopened by ${player ?? this.name}`);
      return this.say(`Reopened to-do #${it.id} "${it.text}". It is ready for the team again.`);
    }
    if (/\b(cancel|remove|delete|drop)\b/.test(m) && it) {
      // a player's no to a proposal holds: review() does not make it again
      const refused = Boolean(player) && it.status === "proposed";
      D.todo.update(it.id, { status: "cancelled",
        ...(refused ? { refused } : {}) },
      `cancelled by ${player ?? this.name}`);
      return this.say(`Took #${it.id} "${it.text}" off the list.`);
    }
    if (/\b(done|finished|complete)\b/.test(m) && it) { D.todo.update(it.id, { status: "done" }, `marked done by ${player ?? this.name}`); return this.say(`Marked #${it.id} "${it.text}" as done.`); }
    if (/\b(work on|start on|go through|do the)\b/.test(m)) { const nx = D.todo.nextFor(this.name); if (!nx) return this.say("There's nothing open on the to-do list."); return this.workTodo(nx); }
    return this.say(D.todo.text(12));
  },
  // one to-do item: the NPC treats it like a request from whoever added it, then records the result on the list
  async workTodo(item) {
    if (!item) return;
    const started = Date.now();
    D.todo.update(item.id, { status: "working", assignee: this.name, started: new Date(started).toISOString() }, `${this.name} started`);
    if (D.team.humans().length) await this.say(`Working on to-do #${item.id}: ${item.text}.`);
    this.todoItem = item.id;
    // the mayor's unblock step rewrites to-dos into bare commands ("goto farm"); the chat parser only knows natural
    // phrasing ("go to the farm"), so those produced no action and looped as "blocked" (to-do #30: 550 times).
    const direct = String(item.text).trim().match(/^([a-z]+)\b\s*(.*)$/i);
    const { LEDGER, OWN_LOG_COMMAND } = require("./actions");
    let step;
    if (direct && (OWN_LOG_COMMAND.test(direct[0])
      || (LEDGER.has(direct[1].toLowerCase())
        && !/\band\b|[,;]/i.test(direct[2])))) {
      await this.dispatchAction([null, direct[1], direct[2]], item.by, item.text, { depth: 1, fromTodo: item.id });
    } else {
      await this.handleRequest(item.by, item.text,
        { depth: 1, fromTodo: item.id });
      // a sentence may need more steps; the mayor's model is paid
      if (!this.cfg.paid) step = 1;
    }
    // the tasks it queued run next; this check runs after them and records the outcome
    this.enqueue({ type: "todocheck", item: item.id, started, duty: true,
      player: item.by, step });
    return `to-do #${item.id} started`;
  },
  async todoCheck(t) {
    const item = D.todo.get(t.item);
    if (!item) return;
    const started = t.started;
    // only what this to-do started counts, not a chore that ran meanwhile
    const mine = D.team.work.entries.filter((entry) =>
      entry.by === this.name && entry.started >= started
      && entry.todo === item.id);
    const last = mine.at(-1);
    const failed = last
      && ["failed", "stopped", "nothing"].includes(last.status);
    const nothing = !mine.length;
    // a refusal for lack of land: no other step makes room (expansion.js)
    const land = failed ? D.land?.answerTo(this.name, started) : null;
    const next = t.step && !nothing && !land && last.result !== approval.WAITING
      && !this.lostTodo(item) ? await this.goOn(t, item, mine) : null;
    if (next?.going) return `to-do #${item.id} goes on: ${next.going}`;
    const idle = onlyWalked(item, mine);
    const isBlocked = next ? next.stuck !== undefined
      : failed || nothing || idle;
    const reason = next?.stuck ?? (failed ? (last.result ?? "it didn't work")
      : idle ? WALKED : "I wasn't sure how to do it");

    this.todoItem = null;
    // interrupted, it stays "working": its check is queued again in the
    // morning, or the scheduler reopens it an hour after a "stop"
    if (this.cancel || this.lostTodo(item)) return;

    if (!isBlocked) {
      const how = next ? next.done : last?.result;
      D.todo.update(item.id,
        { status: "done", finished: new Date().toISOString() },
        `${this.name} finished${how ? `: ${String(how).slice(0, 80)}` : ""}`);
      if (D.team.humans().length) await this.say(`To-do #${item.id} "${item.text}" is done.`);
      return `to-do #${item.id} done`;
    }

    const mayorName = D.behaviors?.roles?.mayor || "Gemini";
    // a task the mayor keeps "unblocking" back to open/working within seconds never sits in "blocked" long enough for
    // Todo.sweepBlocked()'s max-retries rule to see it (that rule only fires while status === "blocked"), so retries can
    // grow unbounded burning LLM calls forever (seen: to-do #66, 48 retries). Check the cap here, before re-entering the loop.
    const { MAX_RETRIES } = require("../todo");
    if ((item.retries || 0) >= MAX_RETRIES) {
      D.todo.update(item.id, { status: "abandoned", finished: new Date().toISOString() }, `${this.name}: ${reason} (abandoned after ${item.retries} attempts without success)`);
      if (D.team.humans().length) await this.say(`To-do #${item.id} "${item.text}" hasn't worked out after several tries, so I'm setting it aside instead of looping on it.`);
      return `to-do #${item.id} abandoned after ${item.retries} retries`;
    }
    D.todo.update(item.id, { status: "blocked", finished: new Date().toISOString() }, `${this.name}: ${reason}`);

    // rewording it makes no room either
    if (land) {
      D.todo.update(item.id, land === "opened"
        ? { status: "open", retries: 0 } : { noLand: land === "waiting" });
      return `to-do #${item.id} found no free plot: ${land}`;
    }

    if (this.name !== mayorName) {
      const blockedMsg = `${mayorName}, to-do #${item.id} ("${item.text}") is blocked: ${reason}. Could you help clarify the steps and think of a plan so we can get it unblocked?`;
      await this.say(blockedMsg);
      await this.syncWithMayorToUnblock(item, reason, mayorName);
      return `to-do #${item.id} blocked, syncing with ${mayorName}`;
    } else {
      const blockedMsg = `To-do #${item.id} ("${item.text}") was blocked: ${reason}. Thinking of a revised plan to get it unblocked...`;
      await this.say(blockedMsg);
      await this.mayorSelfUnblock(item, reason);
      return `to-do #${item.id} blocked, mayor re-evaluating`;
    }
  },

  async syncWithMayorToUnblock(item, reason, mayorName) {
    const mayor = D.team.get(mayorName);
    if (!mayor) {
      log(this.name, `Mayor ${mayorName} not found in team`);
      return;
    }

    log(this.name, `syncing with Mayor ${mayorName} to unblock to-do #${item.id} ("${item.text}")`);
    if (D.todo.get(item.id)?.status !== "blocked") return; // swept or closed meanwhile: don't revive it
    await sleep(2000);

    let plan = null;
    try {
      const prompt = `You are ${mayor.name}, the mayor, boss and master engineer of our Minecraft AI team.
Your helper ${this.name} tried to work on to-do #${item.id}:
${wording(item)}, but got blocked because: "${reason}".

What a helper can do, nothing else:
${stepList()}

Main town locations: ${D.behaviors.mainPlaces?.join(", ") || "plaza, farm, storehouse, stadium, woodland mansion"}
Recent storehouse stock: ${D.inventory?.summary(20) || "fully stocked"}

Analyze why ${this.name} got blocked. Formulate an explicit, concrete instruction that unblocks this task.
Respond ONLY with a valid JSON object in this exact format:
{
  "explanation": "<one short friendly sentence: what to do, or why not>",
  "clarifiedTask": "<command, or empty>",
  "rule": "<When <situation>, <what every helper does next time>; or empty>"
}
${ONE_COMMAND}
${RULE_LIMITS}`;

      const raw = await chatLLM(mayor.cfg.llm,
        `You are ${mayor.name}, mayor of the Minecraft AI town. You solve blocked tasks and provide explicit, working steps to your helpers. Output ONLY JSON.`,
        prompt, { maxTokens: 800, timeoutMs: 90000 });

      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        plan = JSON.parse(jsonMatch[0]);
      }
    } catch (e) {
      log(mayorName, "unblock thinking failed:", e.message);
    }

    if (D.todo.get(item.id)?.status !== "blocked") return;
    if (plan && typeof plan.clarifiedTask !== "string") plan.clarifiedTask = null; // the model sometimes returns an object -> "[object Object]" to-dos
    if (plan?.clarifiedTask?.trim() === "") {
      await giveUpTodo(item, mayor, plan.explanation);
    } else if (plan && plan.clarifiedTask) {
      D.lessons?.addRule({ text: plan.rule, by: mayor.name });
      await mayor.say(`${this.name}, I reviewed to-do #${item.id}. `
        + `${plan.explanation} Let's do: "${plan.clarifiedTask}".`,
        { routine: this.isRoutine() });

      D.todo.update(item.id, {
        status: "open",
        text: plan.clarifiedTask,
        asked: item.asked ?? item.text,
        assignee: this.name,
        blockedAt: null,
      }, `unblocked by ${mayor.name}: ${plan.explanation}`);

      D.team.addWork({
        by: mayor.name,
        type: "unblock",
        label: `unblocked #${item.id} for ${this.name}: ${plan.clarifiedTask}`.slice(0, 80),
        status: "done",
      });

      await sleep(1500);

      this.enqueue({ type: "todo", item: item.id, requestedAt: Date.now() });
    } else {
      await mayor.say(`${this.name}, let's break down to-do #${item.id} `
        + "together. I will review the location and materials in the "
        + "storehouse so we can clear this.",
        { routine: this.isRoutine() });
      D.todo.update(item.id, { status: "open", assignee: this.name, blockedAt: null }, `re-opened by ${mayor.name} for clarification`);
    }
  },

  async mayorSelfUnblock(item, reason) {
    await sleep(2000);
    if (D.todo.get(item.id)?.status !== "blocked") return; // swept or closed meanwhile: don't revive it
    try {
      const prompt = `You are ${this.name}, the mayor and lead engineer.
You are stuck with to-do #${item.id}:
${wording(item)}, because: "${reason}".
What you can do, nothing else:
${stepList()}

Provide a revised, concrete approach to accomplish this goal.
${ONE_COMMAND}
Output ONLY JSON: {"revisedTask": "<command, or empty>",
"explanation": "<short sentence>"}`;

      const raw = await chatLLM(this.cfg.llm, "You are the town mayor solving a blocked task. Output ONLY JSON.", prompt, { maxTokens: 600, timeoutMs: 90000 });
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (D.todo.get(item.id)?.status !== "blocked") return;
      if (jsonMatch) {
        const plan = JSON.parse(jsonMatch[0]);
        if (typeof plan.revisedTask !== "string") {
          throw new Error("no usable revisedTask");
        }
        if (!plan.revisedTask.trim()) {
          await giveUpTodo(item, this, plan.explanation);
          return;
        }
        await this.say(`I've re-evaluated to-do #${item.id}. ${plan.explanation} Resuming with: "${plan.revisedTask}".`);
        D.todo.update(item.id, { status: "open", text: plan.revisedTask,
          asked: item.asked ?? item.text, assignee: this.name,
          blockedAt: null }, `self-unblocked: ${plan.explanation}`);
        this.enqueue({ type: "todo", item: item.id, requestedAt: Date.now() });
        return;
      }
    } catch (e) {
      log(this.name, "mayorSelfUnblock error:", e.message);
    }
    if (D.todo.get(item.id)?.status === "blocked") D.todo.update(item.id, { status: "open", assignee: this.name, blockedAt: null }, "re-attempting with fresh context");
  },

  agendaSlot(t) {
    return this.agendaFor().find((s) => t >= s.from && t < s.to) ?? null;
  },

  async admin(t) {
    const text = String(t.arg ?? "");
    const humans = D.team.humans();
    if (!t.player || D.team.get(t.player)?.bot) return this.say("Only a human player can ask me for server commands.");
    const names = [...humans, ...Object.keys(this.bot.players)].filter((n, i, a) => a.indexOf(n) === i && !D.team.get(n)?.bot);
    const who = names.find((n) => new RegExp(`\\b${n}\\b`, "i").test(text)) ?? (/\b(me|my|i)\b/i.test(text) ? t.player : null);
    const done = [];
    const mode = text.match(/\b(creative|survival|adventure|spectator)\b/i)?.[1]?.toLowerCase();
    if (/\b(de-?op|remove (op|operator|admin))\b/i.test(text) && who) { await rcon(`deop ${who}`); done.push(`${who} is no longer an operator`); }
    else if (/\b(op|operator|admin)\b/i.test(text) && who) { await rcon(`op ${who}`); done.push(`${who} is now an operator`); }
    if (mode && who) { const r = await rcon(`gamemode ${mode} ${who}`); done.push(/No player|not found/i.test(r ?? "") ? `${who} isn't online, so I couldn't set ${mode}` : `${who} is in ${mode} mode`); }
    if (/\bspawn ?point\b|\bset (my |his |her |their )?spawn\b|\bspawn (here|there)\b/i.test(text) && who) {
      const p = await locate(/\bhere\b/i.test(text) && t.player ? t.player : who);
      if (p) { await rcon(`spawnpoint ${who} ${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`); done.push(`${who}'s spawn point is now ${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`); }
    }
    if (/\bworld ?spawn\b/i.test(text) && t.player) {
      const p = await locate(t.player);
      if (p) { await rcon(`setworldspawn ${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`); done.push(`the world spawn is now where ${t.player} stands`); }
    }
    const tpm = text.match(/\b(?:tp|teleport)\s+([A-Za-z0-9_]+)\s+to\s+([A-Za-z0-9_ ']+)/i);
    if (tpm && names.some((n) => n.toLowerCase() === tpm[1].toLowerCase())) {
      const dest = tpm[2].trim().replace(/^(me)$/i, t.player);
      const hit = D.findPlace(dest);
      const target = names.find((n) => n.toLowerCase() === dest.toLowerCase());
      if (target) { await rcon(`tp ${tpm[1]} ${target}`); done.push(`teleported ${tpm[1]} to ${target}`); }
      else if (hit) {
        // a teleport needs a real ground level; a plain-coordinate place may
        // have none
        const { x, y, z } = hit[1];
        if (y !== null) {
          await rcon(`tp ${tpm[1]} ${x + 0.5} ${y} ${z + 0.5}`);
          done.push(`teleported ${tpm[1]} to the ${hit[0]}`);
        }
      }
    }
    if (/\bnight ?vision\b/i.test(text) && (who ?? t.player)) {
      const target = who ?? t.player;
      if (/\b(remove|stop|clear|no more|turn off|take away)\b/i.test(text)) { await rcon(`effect clear ${target} minecraft:night_vision`); done.push(`${target}'s night vision is off`); }
      else { await rcon(`effect give ${target} minecraft:night_vision infinite 0 true`); done.push(`${target} has night vision`); }
    }
    const diff = text.match(/\bdifficulty\s+(peaceful|easy|normal|hard)\b/i);
    if (diff) { await rcon(`difficulty ${diff[1].toLowerCase()}`); done.push(`difficulty is ${diff[1].toLowerCase()}`); }
    if (/\bmake it day|set (the )?time (to )?day\b/i.test(text)) { await rcon("time set day"); done.push("it's daytime"); }
    if (/\bmake it night|set (the )?time (to )?night\b/i.test(text)) { await rcon("time set night"); done.push("it's night"); }
    if (/\b(clear weather|stop (the )?rain|sunny)\b/i.test(text)) { await rcon("weather clear"); done.push("the weather is clear"); }
    if (!done.length) return this.say(`Sorry ${t.player}, I didn't understand which server command you want. Ask me again explicitly, e.g. "set TardyBridge28 to creative", "set my spawn point here", "tp TardyBridge28 to me", "make it day".`);
    D.team.addWork?.({ type: "admin", by: this.name, for: t.player, note: done.join("; ") });
    return this.say(`Done: ${done.join(", ")}.`);
  },

  // Goes to a player who just came, and greets them.
  async welcome({ player, first }) {
    if (!D.team.humans().includes(player)) return "they left";
    this.busy = { label: `welcoming ${player}` };
    await this.comeToPlayer(player);
    if (this.cancel) return "interrupted";
    if (!D.team.humans().includes(player)) return "they left";
    await this.say(greeting(this.name, { player, first }));
    await this.emote("wave", player);
    return `welcomed ${player}`;
  },
  async social(t) {
    const humans = D.team.humans();
    const player = t.player && humans.includes(t.player) ? t.player : humans[Math.floor(Math.random() * humans.length)];
    if (!player) return "nobody to visit";
    this.busy = { label: `hanging out with ${player}` };
    const who = await locate(player);
    if (!who) return "couldn't find them";
    await this.comeToPlayer(player);
    if (this.cancel) return "interrupted";
    const greet = ["Hey", "Hi there", "Hello", "Hiya"][Math.floor(Math.random() * 4)];
    await this.say(`${greet} ${player}! Taking a little break to hang out with you.`);
    await this.emote(["wave", "dance", "jump", "spin"][Math.floor(Math.random() * 4)], player);
    const until = Date.now() + (2 + Math.random() * 2) * 60000;
    let talks = 0;
    while (Date.now() < until && !this.cancel && talks < 3) {
      const now = await locate(player);
      if (!now) break;
      if (flat(now, this.bot.entity.position) > 8) await this.comeToPlayer(player);
      if (this.cancel) break;
      const view = viewOf(D.team, player, now)?.text ?? "";
      const area = areaReport(D.team, now, 10).text;
      try {
        const line = await chatLLM(this.cfg.llm, `You are ${this.name}, ${this.cfg.personality}, a friendly NPC in a family Minecraft town. You came over to hang out with ${player} (a kid or his dad). Say ONE short, warm, natural line (max 160 characters): a genuine opinion or fun observation about what they are looking at or where they are, or a friendly question. No actions, no lists.`,
          `What ${player} sees: ${view}\nAround them: ${area}\nWhat you said so far: ${(this.recent ?? []).slice(-2).join(" | ")}`, { maxTokens: 200, timeoutMs: 60000 });
        const clean = line.replace(/^\s*(ACTION|SEARCH|FETCH):.*$/gim, "").replace(/\s+/g, " ").trim();
        if (clean) await this.say(clean.slice(0, 200));
      } catch {}
      talks++;
      if (Math.random() < 0.5) await this.emote("dance", player);
      await sleep(25000 + Math.random() * 20000);
    }
    if (!this.cancel) await this.say(["That was fun! Back to my chores now - see you around!", "Okay, I'd better get back to work. Catch you later!", "Thanks for hanging out! Off to my agenda again."][Math.floor(Math.random() * 3)]);
    this.offPathSince = Date.now() - 55000;   // head back to the paths shortly after
    return `hung out with ${player}`;
  },
  // The boss's review (Gemini, hourly or when asked): get advice from the helpers, check the work, then delegate
  // to-do jobs and adjust the helpers' agendas. The boss only takes a job itself when a helper failed at it.,

  async review(t) {
    const B = D.behaviors.boss ?? {};
    const helpers = D.team.online().filter((m) => m !== this && !m.cfg.paid);
    this.busy = { label: "reviewing the town's work" };
    const AGENDA_DO = ["garden", "animals", "farm", "storehouse", "craft",
      "bake", "smelt", "rounds", "home", "visit", "wander"];
    const blocked = D.todo.data.items.filter((i) => i.status === "blocked");
    const failed = D.team.work.entries.filter((w) => ["failed", "stopped"].includes(w.status) && Date.now() - w.started < 3 * 3600000).slice(-8).map((w) => `${w.by}: ${w.label} (${w.status}${w.result ? `: ${String(w.result).slice(0, 60)}` : ""})`);
    const facts = {
      time: await D.dayTime(), humansOnline: D.team.humans(), recentWork: D.team.recentWork(30), todoOpen: D.todo.text(12),
      todoBlocked: blocked.map((i) => `#${i.id} ${i.text} (${i.assignee}: ${i.notes?.at(-1) ?? ""})`), failedWork: failed,
      rescues: D.team.work.entries.filter((w) => w.type === "rescue").slice(-5).map((w) => `${w.by}: ${w.label}`),
      agendas: Object.fromEntries(helpers.map((m) => [m.name, m.agendaFor().map((s) => `${s.from}-${s.to} ${s.label} (${s.do})`)])),
      stock: D.inventory.summary(25), shortages: D.stock?.text(),
      supplyJobs: D.stock?.sent ?? "none yet",
      gazette: D.news.historyText(3),
      nation: D.nation ? D.nation.dashboard() : "", lessons: D.lessons ? D.lessons.summary(6) : "",
      rules: D.lessons?.rulesText() ?? "",
      proposals: D.todo.data.items.filter((i) => i.status === "proposed").slice(-MAX_PROPOSALS).map((i) => `#${i.id} ${i.text}`),
      abandonedToday: approval.abandonedLines(D.todo.data.items),
      mining: require("./stewardship").miningSummary(),
      pathProblems: D.pathFix?.unsolved() ?? [],
      townGuard: D.golems?.report ?? "not mustered yet",
      inTrouble: D.townAudit?.report ?? "nobody has looked yet",
      lightning: D.team.work.entries.filter((w) => w.type === "lightning").slice(-1).map((w) => `${w.label} (${new Date(w.started ?? Date.now()).toISOString()})`)[0] ?? "lightning rods never checked yet",
      witchAlerts: D.team.work.entries.filter((w) => w.type === "witch" && Date.now() - (w.started ?? 0) < 7 * 86400000).map((w) => w.label),
    };
    const tip = D.news.data?.advice?.at(-1);
    const adviserOn = D.behaviors.advice?.enabled !== false;
    if (adviserOn && tip?.to === this.name) {
      facts.adviser = `${tip.from} at ${tip.at}: ${tip.text}`;
    }
    // what the city looks like from above, and what would make it more real
    const mapIdeas = await D.mapView?.ideas(
      { ...this.cfg.llm, model: B.model ?? this.cfg.llm.model },
      D.behaviors.mapView, D.behaviors.cityStyle);
    if (mapIdeas) facts.mapIdeas = mapIdeas;
    // the builds that got no plot since the mayor last decided on land
    const refusals = D.state?.land?.refusals ?? [];
    if (refusals.length) {
      facts.noPlotFor = refusals.slice(-5).map(({ what }) => what);
    }
    // what the players built lately, once there are notes of it
    const builds = D.playerBuilds.recent(3);
    if (builds.length) facts.playerBuilds = builds;
    // what machines, golems and villagers already do, and what they could
    const machines = automationReport({ places: D.allPlaces(),
      projects: D.works.data.projects, villagers: D.villagers.list(),
      work: D.team.work.entries, now: Date.now() });
    facts.automation = machines.text;
    facts.automationGaps = machines.gaps;
    facts.automationPlans = (D.behaviors.automationPlans?.plans ?? [])
      .map((plan) => `${plan.name}: ${plan.what} (needs ${plan.needs})`);
    // Generate high-level town reflections from recent events
    if (D.reflections?.reflect) {
      const chat = D.chatlog.recent(20, 1500).join("\n");
      await D.reflections.reflect(this, { work: facts.recentWork,
        todo: facts.todoOpen, stock: facts.stock, chat })
        .catch((error) =>
          log(this.name, "reflection failed:", error.message));
    }

    // Curated skill acquisition: boss researches at most 1 skill every 4 hours for uncompleted milestones
    let newSkillLearned = null;
    const skillLib = D.skills ? D.skills() : null;
    if (skillLib && skillLib.canBossWriteSkill()) {
      const inProg = D.milestones?.inProgress?.() || [];
      const candidate = inProg.find((m) => !skillLib.get(m.title) && !skillLib.get(m.id));
      if (candidate) {
        log(this.name, `boss researching new skill for milestone: ${candidate.title}`);
        try {
          const learned = await skillLib.research(candidate.title, this, { isBoss: true });
          if (learned) newSkillLearned = learned.name;
        } catch (e) {
          log(this.name, "boss skill acquisition failed:", e.message);
        }
      }
    }

    // a spot the NPCs get stuck at that the adviser could not solve is the
    // mayor's; any one is when there is no adviser
    const guide = D.behaviors.advice;
    const adviser = guide?.enabled !== false
      && D.team.online().some((npc) => npc.name === guide?.from);
    if (D.pathFix?.next({ mayor: true, adviser })) {
      const { busy } = this;
      facts.pathLook = await this.fixPath({ mayor: true, adviser })
        .catch((e) => `the look at a path failed: ${e.message}`);
      this.busy = busy;
    }

    // 1. ask the helpers for advice (their own, cheaper models)
    const advice = {};
    for (const h of helpers) {
      try {
        advice[h.name] = (await chatLLM(h.cfg.llm, `You are ${h.name}, ${h.cfg.personality}. ${this.name} is the boss of the town's AI team and asks your advice. Give at most 2 short, practical suggestions (what needs doing, what's going wrong, what you'd like to work on). Plain text, under 300 characters.`,
          JSON.stringify(facts), { maxTokens: 300, timeoutMs: 60000 })).replace(/\s+/g, " ").trim().slice(0, 400);
      } catch { advice[h.name] = "(no answer)"; }
    }
    // 2. the boss decides, and audits what the bots reported since the last
    // audit; what they report from here on is for the next one
    const auditedAt = Date.now();
    const reports = D.routineLog?.digest(
      D.news.data?.reviews?.at(-1)?.auditedAt ?? 0) ?? [];
    let plan = null, raw = "";
    try {
      raw = await chatLLM({ ...this.cfg.llm, model: B.model ?? this.cfg.llm.model },
        `You are ${this.name}, the boss and mayor of an AI-run family Minecraft town. Your helpers are ${helpers.map((h) => h.name).join(", ")} (cheap models; Qwen writes status reports and the Gazette, Mistral does most chores, Glimmer builds and repairs). ` +
        `Check the work, evaluate your helpers' advice, and output ONLY ` +
        `JSON: {"summary": "<1-2 friendly sentences for DaddyAbe79 ` +
        `acknowledging helpers' advice and stating what was assigned>", ` +
        `"assign": [{"npc": "<helper name or ${this.name}>", "task": "<one ` +
        `concrete request in plain words>", "x": <where, for a build>, ` +
        `"z": <where, for a build>}], "propose": [{"task": "<big project: ` +
        `what and where>", "why": "<which goal it serves>", "x": <x>, "z": ` +
        `<z>}], "agenda": {"<helper name>": [{"from": <tick 0-24000>, ` +
        `"to": <tick>, "label": "<short>", "do": "<one of ` +
        `${AGENDA_DO.join("|")}>"}]}, "rules": ["<When ..., ...>"]` +
        (reports.length ? ', "audit": ["<finding>"]' : "") + "}. " +
        `CORE RULES:\n` +
        `- STANDING PRIORITIES (take initiative every review, pick whatever is furthest behind): (1) CITY EXPANSION toward the nation goals (population, beds, jobs): new houses, a new district, workstations; (2) AUTOMATION: useful auto-farms, smelters, sorting, and keeping existing machines working - skip gimmicks like redstone elevators or mini-games; (3) VILLAGER SAFETY: lightning rods so villagers never become witches (see "witchAlerts" and "lightning"), beds, iron golems; (4) MINING: keep the storehouse stocked with coal, iron, copper and diamonds - assign "mine" trips (see "mining" and "stock"); (5) FOOD: farm/bake ONLY if food or crops in "stock" are actually low or a helper reports a real shortage.\n` +
        "- AUTOMATION FIRST (priority 2): before handing out a chore " +
        "again, prefer a redstone machine, an automation line, a golem " +
        "(an iron golem farm, copper golems sorting a copper chest) or " +
        "villagers with workstations that do it for good; \"automation\" " +
        "says what was built and \"automationGaps\" what is missing. Each " +
        "review, put at most one automation project from the gaps in " +
        "\"propose\" with its x and z; it is one of the 2 proposals and " +
        "never repeats one in \"proposals\". Keep the helpers on the " +
        "work machines cannot do (building, mining, repairs, " +
        "villagers' care).\n" +
        "- AUTOMATION DESIGNS: when one of \"automationPlans\" fits a gap, " +
        "start the project's task with \"design\" and its name, then what " +
        "it needs.\n" +
        `- USE HELPERS' ADVICE, and "adviser", your adviser's latest: In ` +
        `"summary", say what they advised and what you did about it - but ` +
        `follow it only when it serves the priorities above.\n` +
        "- STUCK BOTS: \"pathProblems\" are spots no bot could find a way " +
        "to: name them in the summary, so a player can look. " +
        "\"pathLook\" is what you just found out about one.\n" +
        "- YOU APPROVE EVERY NEW BUILD, inside or outside the city " +
        "walls: never ask a player for approval and never say that " +
        "something waits for an OK. A small build goes in \"assign\", a big " +
        "project in \"propose\", with its x and z - plan it well (on open " +
        "ground, beside a street, never on a street or floating). Big " +
        "projects run one at a time; the others wait in \"proposals\", " +
        "your own queue. To tear down, replace, rebuild, move or reroute " +
        "what exists, use \"propose\" too: the players then have " +
        `${approval.ANSWER_DAYS} days to say no. Never propose that for a ` +
        "player's own house or build unless that player asked. At most 2 " +
        "proposals per review, each concrete (what, where, why), and " +
        "never repeat one already in \"proposals\" or \"abandonedToday\" " +
        "(to-dos given up in the last day, with why).\n" +
        (refusals.length ? "- LAND: there was no free plot for the builds " +
        "in \"noPlotFor\": do not assign or propose them, or larger ones, " +
        "again.\n" : "") +
        (mapIdeas ? "- THE CITY FROM ABOVE: \"mapIdeas\" is what you " +
        "noted when you looked at a picture of the city. Each review, " +
        "make one of its ideas that is not done yet an assignment or a " +
        "proposal, with its x and z.\n" : "") +
        (builds.length ? "- PLAYERS' TASTE: \"playerBuilds\" are what the " +
        "human players built lately; give new builds and proposals their " +
        "blocks and details.\n" : "") +
        (reports.length ? "- AUDIT: \"Routine reports\" is what you and " +
        "the helpers did unseen by the players since your last review, " +
        "with how often. Look for work repeated for nothing, failures, " +
        "and claims the facts contradict. Put at most 3 findings in " +
        "\"audit\", each under 120 characters with who and what, or [] " +
        "when all is well. Lines with \"audit:\" are your earlier " +
        "findings: do not repeat them. Fix what you can with an " +
        "assignment or an agenda.\n" : "") +
        "- SUPPLIES: \"shortages\" is what runs out, \"supplyJobs\" whom " +
        "you sent for it last. Assign only what no job is for, or what " +
        "stays short.\n" +
        "- RULES: look how the helpers did their jobs. From what went " +
        "wrong or could go better, put at most 2 rules for next time in " +
        "\"rules\", each \"When <situation>, <what to do>\" in at most " +
        "30 words, or []. They are told to all helpers. \"rules\" in the " +
        "facts are yours so far: do not repeat them; a better one on the " +
        `same matter replaces the old one. ${RULE_LIMITS}\n` +
        "- VILLAGERS AND GOLEMS: \"inTrouble\" is what your last look at " +
        "them found. Who needs help again and again has a cause to " +
        "be removed: assign that.\n" +
        `- BOSS ROLE: As the mayor, you delegate everyday tasks to Mistral and Qwen, stepping in directly ONLY if a task is blocked or failed.\n` +
        `- At most 4 assignments: chores, repairs, workstations, labels, lightning rods ("check the lightning rods"), mining runs ("go on a mining run"), automation upkeep. Do not repeat work done in the last hour.`,
        `Facts: ${JSON.stringify(facts)}\n` +
        `Helpers' advice: ${JSON.stringify(advice)}` +
        (reports.length ? `\nRoutine reports: ${JSON.stringify(reports)}`
          : ""), { maxTokens: 1800, timeoutMs: 120000 });
      plan = JSON.parse(raw.replace(/^[^{]*/, "").replace(/[^}]*$/, ""));
    } catch (e) { log(this.name, "review plan failed:", e.message, raw.slice(0, 200)); }
    if (!plan) return "review failed";
    // 3. apply: to-do jobs with an assignee, validated agendas
    const names = new Set([this.name, ...helpers.map((h) => h.name)]);
    const failedTexts = [...blocked.map((i) => i.text.toLowerCase()), ...failed.map((f) => f.toLowerCase())];
    const assigned = [];
    const isNpc = (name) => D.team.isNpc(name);
    // as the mayor's model saw the queue when it wrote the plan
    const seen = D.todo.data.items.map((item) => ({ ...item }));
    // the queue piled up once (199, ~10 a day): old ones expire, and it
    // has a cap
    for (const item of D.todo.data.items) {
      const age = Date.now() - Date.parse(item.created);
      if (item.status !== "proposed" || !(age > PROPOSAL_DAYS * DAY_MS)) {
        continue;
      }
      D.todo.update(item.id, { status: "cancelled" },
        `expired: not started within ${PROPOSAL_DAYS} days`);
    }
    // the queue moves on: the oldest project starts when none is under way
    // and a helper is online
    const queue = approval.fromQueue(D.todo.data.items, isNpc);
    if (queue.start && helpers.length) {
      const { id, text } = queue.start, assignee = helpers[0].name;
      D.todo.update(id, { status: "open", mayorApproved: true, assignee },
        `approved by the mayor ${this.name}: its turn in the queue`);
      assigned.push(`#${id} ${assignee}: ${text} (next in the queue)`);
    }
    const proposals = Array.isArray(plan.propose) ? [...plan.propose] : [];
    for (const a of (plan.assign ?? []).slice(0, 4)) {
      if (!names.has(a.npc) || !a.task) continue;
      const task = String(a.task).slice(0, 180);
      if (approval.isQueued(seen, task)) {
        continue;
      }
      if (approval.needsAnswer(D.todo.data.items, task, isNpc)) {
        proposals.push({ task, x: a.x, z: a.z,
          why: "it changes what exists" });
        continue;
      }
      // a machine waits in the queue while a big project is on
      if (approval.startsMachine(task)
          && approval.bigProjectOpen(D.todo.data.items)) {
        proposals.push({ task, x: a.x, z: a.z,
          why: "another big project is still under way" });
        continue;
      }
      if (a.npc === this.name && !failedTexts.some((f) => f.includes(task.toLowerCase().slice(0, 20)) || task.toLowerCase().includes(f.slice(0, 20)))) {
        const fallback = helpers[0]?.name; if (!fallback) continue; a.npc = fallback;   // the boss only takes failed/blocked work
      }
      const text = approval.withSpot(task, a);
      // a reworded job may hand over one that is stuck, or whose NPC is away
      const underWay = (open) => open.status !== "blocked"
        && (!open.assignee || names.has(open.assignee));
      const same = D.todo.open().find((open) =>
        open.text.toLowerCase() === text.toLowerCase()
        || (underWay(open) && approval.sameJob(open.text, text)));
      if (same) {
        log(this.name, `not assigned, open as #${same.id}: ${text}`);
        continue;
      }
      const item = D.todo.add(text, `${this.name} (boss)`, { assignee: a.npc });
      assigned.push(`#${item.id} ${a.npc}: ${text}`);
    }
    const proposed = [];
    const room = Math.max(0, MAX_PROPOSALS - D.todo.data.items.filter((x) => x.status === "proposed").length);
    // what a player said no to is not proposed again
    const known = D.todo.data.items.filter((item) => item.refused
      || ["proposed", "open", "working", "claimed"].includes(item.status))
      .map((item) => item.text.toLowerCase());
    // upgrades of a city building, looked up online every few hours, come
    // under the same caps and repeats check as any other proposal; one at
    // most, and no look unless a slot is left for the mayor's own
    const fits = Math.min(2, room);
    const upgrades = fits > 1 ? await D.buildResearch.turn(
      { ...this.cfg.llm, model: B.model ?? this.cfg.llm.model }, {
        config: D.behaviors.buildResearch, style: D.behaviors.cityStyle,
        places: D.allPlaces(), known: (kind) => skillLib?.relevant(kind),
        limit: 1,
      }) : [];
    // dropped before the cap, so that another proposal gets the slot
    const fresh = (proposal) => {
      const task = String(proposal?.task ?? "").trim().slice(0, 180);
      if (!approval.repeatsAbandoned(D.todo.data.items, task)) return true;
      log(this.name, `not proposed, abandoned in the last day: ${task}`);
      return false;
    };
    for (const p of approval.toPropose(proposals.filter(fresh),
      upgrades.filter(fresh), known, fits)) {
      const task = String(p.task).trim().slice(0, 180);
      // one big project at a time, so the helpers are not buried under them
      const start = helpers.length > 0
        && !approval.needsAnswer(D.todo.data.items, task, isNpc)
        && !approval.bigProjectOpen(D.todo.data.items);
      const text = approval.withSpot(task, p);
      const why = String(p.why ?? "").slice(0, 120);
      const item = D.todo.add(text, `${this.name} (boss)`,
        { assignee: start ? helpers[0].name : null });
      if (start) {
        D.todo.update(item.id, { status: "open", mayorApproved: true },
          `approved by the mayor ${this.name}: ${why}`);
        assigned.push(`#${item.id} ${item.assignee}: ${text}`);
        continue;
      }
      D.todo.update(item.id, { status: "proposed" },
        `queued by ${this.name}: ${why}`);
      proposed.push(`#${item.id} ${text}`);
    }
    for (const b of blocked) {
      if (assigned.some((s) => s.includes(b.text))) continue;
      if (b.assignee !== this.name && (b.notes ?? []).length) { D.todo.update(b.id, { status: "open", assignee: this.name }, `${this.name} (boss) is taking it over after it got blocked`); assigned.push(`#${b.id} ${this.name}: ${b.text} (taken over)`); }
    }
    const agendaChanges = [];
    for (const [npc, slots] of Object.entries(plan.agenda ?? {})) {
      if (!helpers.some((h) => h.name === npc) || !Array.isArray(slots) || slots.length < 2) continue;
      const ok = slots.every((s) => Number.isFinite(s.from) && Number.isFinite(s.to) && s.from >= 0 && s.to <= 24000 && s.from < s.to && AGENDA_DO.includes(s.do) && s.label);
      if (!ok) continue;
      const clean = slots.map((s) => ({ from: Math.round(s.from), to: Math.round(s.to), label: String(s.label).slice(0, 60), do: s.do }));
      D.agenda.plan(npc, clean);
      agendaChanges.push(npc);
    }
    const audit = (reports.length && Array.isArray(plan.audit)
      ? plan.audit : [])
      .filter((finding) => typeof finding === "string" && finding.trim())
      .map((finding) => finding.trim().slice(0, 160)).slice(0, 3);
    const rules = (Array.isArray(plan.rules) ? plan.rules : []).slice(0, 2)
      .map((text) => D.lessons?.addRule({ text, by: this.name })?.text)
      .filter(Boolean);
    const record = { at: new Date().toISOString(), by: this.name,
      summary: String(plan.summary ?? "").slice(0, 300), advice, assigned,
      proposed, agendaChanges, auditedAt, audit };
    // the next audit reads them there
    for (const finding of audit) {
      D.routineLog?.add(this.name, `audit: ${finding}`);
    }
    D.news.data.reviews = [...(D.news.data.reviews ?? []), record].slice(-48);
    D.news.save();
    D.team.addWork({ by: this.name, type: "review", label: `boss review: ${assigned.length} jobs assigned${agendaChanges.length ? `, agenda updated for ${agendaChanges.join(", ")}` : ""}`, status: "done" });
    const planned = proposed.length ? ` Planned after that: ${proposed
      .map((line) => line.replace(/^#\d+ /, "")).join("; ")}.` : "";
    if (D.team.humans().length) {
      const { waiting } = approval.fromQueue(D.todo.data.items, isNpc);
      const asks = waiting.length ? ` May we? ${waiting
        .map(({ id, text }) => `#${id} ${text}`).join("; ")}. Say "approve `
        + '#N" or "todo cancel #N"; without an answer it can start '
        + `${approval.ANSWER_DAYS} days after it was proposed.` : "";
      const jobs = assigned.length ? ` Jobs: ${assigned
        .map((line) => line.replace(/^#\d+ /, "")).join("; ")}.` : "";
      const agendas = agendaChanges.length
        ? ` I adjusted ${agendaChanges.join(" and ")}'s agenda.` : "";
      const findings = audit.length ? ` Log audit: ${audit.join("; ")}.` : "";
      const next = rules.length ? ` From now on: ${rules.join(" ")}` : "";
      await this.say(`Team check-in: ${record.summary}${jobs}${agendas}`
        + planned + asks + findings + next);
    }
    if (proposed.length) {
      log(this.name, `review queued: ${proposed.join(" | ")}`);
    }
    return `review: ${assigned.length} assigned, ${proposed.length} queued`;
  },
  // The adviser (config/behaviors.json advice) tells the mayor every few
  // hours what matters, from the town's real state; the reviews read it.
  async advice(t) {
    const cfg = D.behaviors.advice ?? {};
    const mayor = D.team.get(cfg.to ?? D.behaviors.roles?.mayor);
    this.busy = { label: `advising ${mayor?.name ?? "the mayor"}` };
    const facts = {
      work: D.team.recentWork(25), todo: D.todo.text(10), gazette: D.news.historyText(6), stock: D.inventory.summary(30),
      villagers: D.villagers.summary(15), animals: D.animals.summary(8), streets: D.works.summary(), rescues: D.team.work.entries.filter((w) => w.type === "rescue").slice(-5).map((w) => `${w.by}: ${w.label}`),
      lastReports: D.chatlog.recent(20, 1500).filter((l) => /Mayor's report/.test(l)).slice(-2),
    };
    const llm = { ...this.cfg.llm, model: cfg.model ?? this.cfg.llm.model };
    let text = "";
    try {
      text = await chatLLM(llm,
        `You are ${this.name}, the mayor's adviser in an AI-run Minecraft ` +
        `town. Give ${mayor?.name ?? "the mayor"}, who runs the town and ` +
        `delegates chores, short, practical advice for the next ` +
        `${cfg.everyHours ?? 6} hours: at most 4 bullet points on ` +
        `priorities, what to delegate to which helper, problems you notice ` +
        `(stuck NPCs, shortages, unfinished to-dos) and one idea the kids ` +
        `would enjoy. Use only the facts. Plain text, under 700 characters.`,
        JSON.stringify(facts), { maxTokens: 700, timeoutMs: 90000 });
    } catch (e) { log(this.name, "advice failed:", e.message); return "advice failed"; }
    text = text.replace(/\s+/g, " ").trim().slice(0, 900);
    if (!text) return "no advice";
    D.news.data.advice = [...(D.news.data.advice ?? []), { at: new Date().toISOString(), from: this.name, to: mayor?.name, text }].slice(-40);
    D.news.save();
    D.team.addWork({ by: this.name, type: "advice", label: `advice for ${mayor?.name}: ${text}`.slice(0, 80), status: "done" });
    if (D.team.humans().length) await this.say(`${mayor?.name ?? "Mayor"}, my advice for the next hours: ${text}`);
    return "advised the mayor";
  },

  async news(t) {
    const msg = `${t.message ?? ""} ${t.text ?? ""}`.toLowerCase();
    let issue = D.news.latest();
    if (!issue || /\b(write|publish|new issue|fresh|update)\b/.test(msg) || Date.now() - Date.parse(issue.at) > 3 * 3600000) {
      this.busy = { label: "writing the Wolf Ridge Gazette" };
      const writer = D.team.get(D.behaviors.roles?.reporter) ?? this;
      issue = await D.news.write(writer);
    }
    const player = t.player && !D.team.get(t.player)?.bot ? t.player : null;
    const gave = player ? await D.news.giveCopy(player) : false;
    return this.say(`Wolf Ridge Gazette #${issue.number}: ${issue.headline}. ${issue.items.slice(0, 2).join(" ")}${gave ? " I put a copy in your inventory." : ""}`);
  }
};

module.exports = {
  FACTS,
  YES,
  NO,
  dialogueMethods,
  ensureAddressed,
};
