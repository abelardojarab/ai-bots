// Team-aware NPC behaviors, installed onto the AiBot class. Everything here is shared by every NPC (current and future).
const { Vec3 } = require("vec3");
const { goals } = require("mineflayer-pathfinder");
const { log, sleep, withTimeout, rcon, locate, chatLLM } = require("./core");
const { viewOf, areaReport, dir } = require("./perception");
const crafting = require("./crafting");
const store = require("./storehouse");

let D = null;   // shared dependencies, set by init()
function init(deps) { D = deps; }
function deps() { return D; }

const nodePath = require("path");
const { readJSON, writeJSON } = require("./core");
const DATA = (f) => nodePath.join(__dirname, "..", f);
const titleCase = (s) => String(s).replace(/\b[a-z]/g, (c) => c.toUpperCase());
const pretty = (s) => String(s ?? "").replace(/^minecraft:/, "").replace(/_/g, " ");
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const LEDGER = new Set(["review", "social", "advice", "news", "path", "reroute", "move", "undo", "signposts", "repair", "animal", "carts", "maintenance", "makelabels", "harvest", "feed", "collect", "rename", "labels", "build", "design", "plant", "lights", "mural", "decorate", "path", "farm", "garden", "animals", "tame", "kindness",
  "learn", "improve", "villagers", "craft", "bake", "rounds", "storehouse", "remap", "play", "report"]);
const FACTS = {
  places: /\b(main|important|key|all( the)?)\s+(locations?|places?)\b|\bwhere can (i|we) go\b|\blist (of |all )?(the )?(locations?|places?)\b|\bwhat (locations?|places?)\b/i,
  villagers: /\bvillagers?\b[^?]*\b(names?|who|list|called|jobs?|doing)\b|\b(names?|list|who are)\b[^?]*\bvillagers?\b/i,
  walls: /\b(city walls?|outer walls?|the walls?|edges?|borders?|boundar(y|ies)|contour|city limits?|how big is the city)\b/i,
  stock: /\b(what|how much|how many|list)\b[^?]*\b(resources|stock|in the storehouse|do we have|items do we)\b/i,
  stadium: /\bstadium\b[^?]*\b(size|dimensions?|how big)\b/i,
  agenda: /\b(agenda|schedule|plan for today|what are you doing today)\b/i,
};
const YES = /^\s*(yes|yeah|yep|sure|ok|okay|do it|go ahead|please do|confirm|summon it)\b/i;
const NO = /^\s*(no|nope|don'?t|cancel|never ?mind|stop)\b/i;

const methods = {
  // ================= knowledge everyone shares =================
  mainPlacesText() {
    const all = D.allPlaces();
    const main = D.behaviors.mainPlaces.map((k) => (all[k] ? `${k} (${all[k].x} ${all[k].y} ${all[k].z})` : null)).filter(Boolean);
    const outside = (D.behaviors.cityOutsideWalls ?? []).map((p) => p.name);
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
    const ag = D.behaviors.agenda;
    return ag[this.name] ?? ag.default;
  },
  agendaText() {
    return `My agenda today: ${this.agendaFor().map((s) => `${s.from}-${s.to}: ${s.label}`).join("; ")}. Anyone can interrupt me any time.`;
  },

  persona(player, ctx = {}) {
    const home = D.state.houses[this.name];
    const cfg = this.cfg;
    const e = home ? D.houseEntrance(home) : null;
    const teammates = D.team.teamSummary(this.name);
    return [
      `You are ${this.name}, ${cfg.personality}. You are one of the AI NPCs (${[...D.team.members.keys()].join(", ")}) who live as players in a walled medieval Minecraft city with the human players.`,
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
      (() => { const c = D.chatlog.recent(25, 2200); return c.length ? `Recent town chat everyone heard (oldest first):\n${c.join("\n")}` : ""; })(),
      D.animals.summary(10),
      D.works.summary(),
      D.todo.text(10),
      (() => { const a = D.news.data.advice?.at(-1); return a && this.name === D.behaviors.advice?.to ? `${a.from}'s latest advice to you as mayor (${a.at.slice(0, 16).replace("T", " ")}): ${a.text}` : ""; })(),
      D.news.latest() ? `Latest Wolf Ridge Gazette (Villager News) #${D.news.latest().number}: ${D.news.latest().headline} - ${D.news.latest().items.join(" | ")}` : "",
      D.news.data.history?.length > 1 ? `Town history from earlier Gazette issues (newest first) - use it as the reference for what happened before: ${D.news.historyText(8)}` : "",
      D.beds.summary(),
      this.mainPlacesText(),
      `City walls: ${D.team.wallsSummary()}`,
      ctx.nearPlace ? `${player} is near the ${ctx.nearPlace}.` : "",
      home ? `Your own house front door is at ${e.x} ${e.y} ${e.z}. The players' shared home is the converted pillager watchtower at ${D.state.playerHome.x} ${D.state.playerHome.y} ${D.state.playerHome.z}. DaddyAbe79 (Abe) sleeps in Abe's House (door -41 69 28).` : "",
      cfg.pet ? `Your pet ${cfg.pet.type} is called ${cfg.pet.name}.` : "",
      `Town: ${D.villagers.list().length} named villagers (ask me for the list). ${D.inventory.summary(25)}.`,
      `Skills you know: ${D.skillsSummary()}.`,
      (this.recent?.length ? `Things you said recently: ${this.recent.join(" | ")}.` : ""),
      `If the player asks you to DO something, end your reply with one ACTION line (or up to 4 in order for multi-step jobs):`,
      D.ACTIONS.join("\n"),
      `Only add ACTION lines when asked to do something. Never claim you did something you have no ACTION for.`,
      `You can read and edit the town's rule files: reply with ONLY 'READ: <path>' to read a file in ~/containers/ai-bots (README.md, config/behaviors.json, config/npcs.json, config/areas.json, skills/...). To change ONE setting when a player asks, reply with ONLY 'SET: <json file> <dotted.key> = <json value>' (e.g. SET: config/behaviors.json social.chance = 0.3, or SET: config/behaviors.json personaRules[+] = "new rule" to add to a list). To replace a whole small file, reply with 'WRITE: <path>' on one line followed by the complete new file content in a \`\`\` code block (only config/ and skills/; JSON must stay valid; always READ the file first and keep everything you don't mean to change). The previous version is backed up automatically.`,
      this.name === D.behaviors.roles?.boss ? `As the boss you can run allowlisted operations when a player asks: reply with ONLY 'OPS: <command>'. ${D.ops?.help() ?? ""}. There is no shell.` : "",
      `You can use the internet. If you need current real-world facts, reply with ONLY the line 'SEARCH: <query>' (you will get search results and the text of the top pages), or 'FETCH: <url>' to read one page. Anything that can change after your training (sports results, news, prices, releases, weather) MUST be looked up with SEARCH or FETCH first - never answer it from memory. For weather use FETCH: https://wttr.in/<City,State>?format=4 for now, or FETCH: https://wttr.in/<City,State>?1&T for today's forecast. Never say you can't look things up.`,
    ].filter(Boolean).join("\n");
  },

  // ================= conversation =================
  async handleRequest(player, message, opts = {}) {
    this.pending ??= {};
    this.history ??= new Map();
    const depth = opts.depth ?? 0;
    // a yes/no answer to a question we asked earlier
    const pend = this.pending[player];
    if (pend && Date.now() - pend.at < 5 * 60000) {
      if (YES.test(message)) { delete this.pending[player]; await this.say("Okay, on it!"); this.enqueueHuman({ ...pend.task, confirmed: true }, !opts.from); return; }
      if (NO.test(message)) { delete this.pending[player]; await this.say("Alright, I won't."); return; }
    }
    // facts every NPC answers the same way, straight from the shared records
    if (FACTS.places.test(message) && !/\b(take|bring|lead|go)\b/i.test(message)) return this.say(this.mainPlacesText());
    if (FACTS.villagers.test(message)) {
      if (!D.villagers.list().length) { await this.say("Let me check on everyone in town first..."); await D.villagers.check(this.name, true); }
      return this.say(`Our villagers: ${D.villagers.summary()}.`);
    }
    if (FACTS.stadium.test(message)) return this.say(this.stadiumText());
    if (FACTS.walls.test(message) && /\b(where|what|how|which|tell|show|list)\b/i.test(message)) return this.say(D.team.wallsSummary());
    if (FACTS.stock.test(message)) { await D.inventory.refresh(); return this.say(D.inventory.summary(40)); }
    if (FACTS.agenda.test(message)) return this.say(this.agendaText());
    if (/\b(what|which|list)\b[^?]*\bskills?\b|\bskill (library|list)\b/i.test(message) && !/\b(learn|improve|update)\b/i.test(message)) {
      const all = require("./skills").Skills.prototype.list.call({ index: () => readJSON(nodePath.join(__dirname, "..", "skills", "index.json"), { skills: {} }) });
      return this.say(`Our shared skills (${all.length}): ${all.map((s) => `${s.name} v${s.version}`).join(", ")}. Say "improve the skill <name>" to update one from the web.`);
    }
    if (/\b(what happened|history|earlier news|past news|old news|last (few )?(issues|gazettes?)|news archive)\b/i.test(message) && D.news.data.history?.length) return this.say(`Recent Gazette headlines: ${(D.news.data.history ?? []).slice(-3).reverse().map((h) => `#${h.number} ${h.headline.charAt(0) + h.headline.slice(1).toLowerCase()}`).join("; ")}. The full story and earlier news are in the Gazette at the plaza lectern - ask me for a copy!`);

    const ctx = { from: opts.from };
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
      // real-world questions that change over time are always looked up, even if the model tried to answer from memory
      if (!/^\s*(SEARCH|FETCH):/im.test(reply) && /\b(weather|forecast|temperature|news|who won|winner|score|price|stock market|latest|current(ly)?|today|tonight|tomorrow|this (week|year)|release date|world cup|election|president)\b/i.test(message) && !/\b(our|town|city|villagers?|minecraft|storehouse|agenda|gazette)\b/i.test(message)) {
        const q = message.replace(new RegExp(`\\b(${[...D.team.members.keys()].join("|")})\\b`, "gi"), "").trim();
        const city = message.match(/\b(?:in|for)\s+([A-Z][a-zA-Z]+(?:[ ,]+[A-Z][a-zA-Z]+)*)/);
        reply = /\b(weather|forecast|temperature)\b/i.test(message) && city ? `FETCH: https://wttr.in/${encodeURIComponent(city[1].replace(/\s+/g, "+"))}?1&T` : `SEARCH: ${q}`;
      }
      // web tools (same as the orchestrator agents): SEARCH (SearXNG + read the top pages) and FETCH (read one page)
      let webSeen = false;
      this._opsRan = false;
      for (let round = 0; round < 4; round++) {
        const s = reply.match(/^\s*SEARCH:\s*(.+)$/im), f = reply.match(/^\s*FETCH:\s*(https?:\/\/\S+)/im);
        const rd = reply.match(/^\s*READ:\s*(\S+)/im), wr = reply.match(/^\s*WRITE:\s*(\S+)\s*\n+```[a-z]*\n([\s\S]*?)\n```/im);
        const st = reply.match(/^\s*SET:\s*(\S+)\s+([A-Za-z0-9_.\[\]+-]+)\s*=\s*(.+)$/im);
        const op = reply.match(/^\s*OPS:\s*(.+)$/im);
        if (!s && !f && !rd && !wr && !st && !op) break;
        let found = "";
        const { webSearch, webFetch } = require("./core");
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
      await this.say("Sorry, my head is foggy right now. Try me again in a bit.");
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
      else if (comeTo && !/^(me|us|here)\b/.test(comeTo[1]) && (this.resolveArea(comeTo[1]) || D.findPlace(comeTo[1]))) actions = [[null, "goto", comeTo[1]]];
      else if (place && D.findPlace(place[1])) actions = [[null, "lead", place[1]]];
      else if (emote) actions = [[null, "emote", emote[1].replace("say ", "").replace("do something ", "")]];
      else if (/\b(minecart|cart|wagon|train) (chase|race|tag)\b|\bchase\b.*\b(minecarts?|carts?|wagons?|train)\b/.test(m)) actions = [[null, "play", "cart chase"]];
      else if (/\bplay (soccer|football|tag)\b/.test(m)) actions = [[null, "play", m.match(/soccer|football|tag/)[0]]];
      else if (/\b(clean|clear|tidy|collect|pick up)\b.*\b(tracks?|minecarts?|carts?|wagons?|rails?)\b/.test(m)) actions = [[null, "carts", ""]];
      else if (/\b(repair|fix|rebuild|mend)\b.*\b(doors?|paths?|labels?|signs?|houses?)\b/.test(m)) actions = [[null, "repair", ""]];
      else if (/\b(catch|tame|pet|lasso|leash|cuddle)\b/.test(m) && D.animals.find(m, D.team.snapshot.players[player])) actions = [[null, "animal", message]];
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
    // server commands a player asks for (op, gamemode, time, weather) are done exactly, whatever the model said
    if (!opts.depth && !D.team.get(player)?.bot && /\b(op|operator|admin|creative|survival|adventure|spectator|gamemode|make it (day|night)|clear weather|stop (the )?rain|spawn ?point|set (my |his |her |their )?spawn|world ?spawn|difficulty|night ?vision|(tp|teleport) [a-z0-9_]+ to)\b/i.test(message) && !/\b(tp|teleport) (to )?me\b/i.test(message)) {
      actions = actions.filter((a) => a[1] !== "admin");
      actions.unshift([null, "admin", message]);
    }
    // an operation already answered through the tool loop shouldn't run a second time as an action
    if (this._opsRan) actions = actions.filter((a) => a[1] !== "ops");
    const spoken = reply.replace(/^\s*(ACTION|SEARCH|FETCH|READ|SET|OPS):.*$/gim, "").trim();
    if (spoken) await this.say(spoken);
    else if (!actions.length) await this.say(`Sorry ${player}, I didn't understand that. Can you ask me again more explicitly?`);
    for (const act of actions) await this.dispatchAction(act, player, message, { ...opts, depth });
  },

  async dispatchAction(action, player, message, opts = {}) {
    const rawArg = (action[2] ?? "").trim().replace(/^[<"']+|[>"'.]+$/g, "");
    let type = action[1].toLowerCase();
    if (type === "guard" || type === "protect") type = "follow";
    const task = { type, arg: rawArg.split(/\s+/)[0]?.toLowerCase(), text: rawArg, player, message, requestedAt: Date.now(), fast: /\bfast\b/i.test(message ?? ""),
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
    if ((type === "build" || type === "design") && !/\b(build|construct|make|create|design)\b/i.test(message)) return;
    // don't repeat work the team already did recently
    const rule = D.behaviors.dedupe[type === "plant" ? "plant" : type];
    if (rule && !/\b(again|more|anyway|still|another|extra)\b/i.test(message)) {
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

  // ================= running tasks (with the shared work log) =================
  async runTask(t) {
    this.current = t;
    let id = null;
    if (LEDGER.has(t.type)) {
      const pos = D.team.snapshot.players[t.player] ?? this.bot.entity?.position;
      id = D.team.addWork({ by: this.name, type: t.type, label: `${t.type}${t.text ? ` ${t.text}` : ""}${t.friend ? ` for ${t.friend}` : ""}`.slice(0, 80),
        player: t.player, agenda: !!t.agenda, ...(pos ? { x: Math.floor(pos.x), z: Math.floor(pos.z) } : {}) });
    }
    try {
      const handler = EXTRA[t.type];
      const res = handler ? await handler.call(this, t) : await D.baseRunTask.call(this, t);
      if (id) D.team.updateWork(id, { status: this.cancel ? "stopped" : "done", ...(typeof res === "string" ? { result: res.slice(0, 120) } : {}) });
      return res;
    } catch (e) {
      if (id) D.team.updateWork(id, { status: "failed", result: e.message });
      throw e;
    } finally {
      this.current = null;
      if (this.scaffold) await this.dropScaffold().catch(() => {});
    }
  },

  // ================= moving around =================
  frontOf(who, distance) {
    const f = dir(who.yaw, 0), d = distance ?? D.behaviors.walking.frontDistance;
    const tx = Math.floor(who.x + f.x * d), tz = Math.floor(who.z + f.z * d);
    for (const y of [Math.floor(who.y), Math.floor(who.y) + 1, Math.floor(who.y) - 1]) {
      const feet = D.team.blockAt(tx, y, tz), head = D.team.blockAt(tx, y + 1, tz), ground = D.team.blockAt(tx, y - 1, tz);
      if (feet && head && ground && /^(air|light|short_grass|tall_grass)$/.test(feet.name) && /^(air|light)$/.test(head.name) && ground.boundingBox === "block") {
        return { x: tx + 0.5, y, z: tz + 0.5 };
      }
    }
    return { x: who.x, y: who.y, z: who.z };
  },
  async faceName(name) {
    const e = this.bot.players[name]?.entity;
    if (e) return this.bot.lookAt(e.position.offset(0, 1.6, 0), true).catch(() => {});
    const who = await locate(name);
    if (who) await this.bot.lookAt(new Vec3(who.x, who.y + 1.6, who.z), true).catch(() => {});
  },
  async comeToPlayer(player, retarget = 0) {
    const who = await locate(player);
    if (!who) { await this.say(`I can't find ${player} right now.`); return; }
    const front = this.frontOf(who);
    const me = this.bot.entity.position;
    const d = flat(front, me);
    if (d > D.behaviors.walking.teleportBeyond) return this.teleportToPlayer(player);
    if (d > 3) {
      if (d > 20 && retarget === 0) await this.say(`Coming, ${player}! Walking over along the paths.`);
      const r = await this.walkRoute(front, { follow: player, retarget });
      if (r === "retarget") return this.comeToPlayer(player, retarget + 1);
    }
    await this.faceName(player);
    this.bot.swingArm();
  },
  async teleportToPlayer(player) {
    const who = await locate(player);
    if (!who) { await this.say(`I can't find ${player} right now.`); return; }
    const f = this.frontOf(who);
    await rcon(`tp ${this.name} ${f.x} ${f.y} ${f.z} facing entity ${player} eyes`);
    await rcon(`execute at ${player} run playsound minecraft:entity.enderman.teleport player @a ~ ~ ~ 0.6 1.4`);
    await this.settle();
  },
  // Walk along the shared road routes; lays a dirt footpath across open lawn where there is none.
  async walkRoute(target, opts = {}) {
    this._walking = (this._walking ?? 0) + 1;
    try { return await this.walkRouteInner(target, opts); } finally { this._walking--; }
  },
  async walkRouteInner(target, opts = {}) {
    const bot = this.bot, W = D.behaviors.walking;
    const me = bot.entity.position;
    const far = flat(target, me);
    if (far > W.teleportBeyond || this.current?.fast) {
      await rcon(`tp ${this.name} ${target.x} ${target.y} ${target.z}`);
      await this.settle();
      return "teleported";
    }
    const plan = D.routes.hasGrid() ? D.routes.plan(me, target) : null;
    if (!plan) { await this.goTo(target.x, target.y, target.z, 1.5, Math.max(20000, far * 800)); return "walked"; }
    let built = 0, lastCell = 0, stuck = 0;
    const started = Date.now();
    for (let i = 0; i < plan.waypoints.length; i++) {
      if (this.cancel) return "cancelled";
      const wp = plan.waypoints[i];
      const legMs = Math.max(8000, flat(wp, bot.entity.position) * 900);
      let ok = false;
      await this.openDoorsToward(wp);
      for (let attempt = 0; attempt < 3 && !ok && !this.cancel; attempt++) {
        ok = await withTimeout(bot.pathfinder.goto(new goals.GoalNear(wp.x + 0.5, wp.y, wp.z + 0.5, 1.3 + attempt)), legMs).then(() => true).catch(() => false);
        if (!ok) { bot.pathfinder.setGoal(null); await this.openDoorsToward(wp); await sleep(400); }
      }
      if (!ok) {
        // truly stuck (e.g. boxed in): hop to the waypoint so we don't stand there forever
        stuck++;
        log(this.name, `stuck on the way, hopping to ${wp.x} ${wp.y} ${wp.z}`);
        await rcon(`tp ${this.name} ${wp.x + 0.5} ${wp.y} ${wp.z + 0.5}`);
        await sleep(400);
      }
      if (!opts.noPaths && built < 300) {
        const idx = plan.cells.findIndex((c, k) => k >= lastCell && c.x === wp.x && c.z === wp.z);
        if (idx > lastCell) { built += await this.buildPathAlong(plan.cells.slice(lastCell, idx + 1)); lastCell = idx; }
      }
      if (opts.player) {
        const until = Date.now() + 20000;
        let nag = 0;
        for (;;) {
          const pw = D.team.snapshot.players[opts.player];
          if (!pw || flat(pw, bot.entity.position) <= 10 || Date.now() > until || this.cancel) break;
          if (Date.now() - nag > 12000) { nag = Date.now(); await this.say(`This way, ${opts.player}!`); }
          await sleep(1000);
        }
      }
      if (opts.follow && i % 3 === 2 && (opts.retarget ?? 0) < 4) {
        const who = await locate(opts.follow);
        if (who && flat(who, target) > 6) return "retarget";
      }
        if (Date.now() - started > (far * 1500 + 120000)) { log(this.name, "walk took far too long, hopping to the target"); await rcon(`tp ${this.name} ${target.x} ${target.y} ${target.z}`); break; }
    }
    await this.goTo(target.x, target.y, target.z, 1, 8000);
    if (built) {
      D.routes.saveGrid();
      D.team.addWork({ by: this.name, type: "footpath", label: `laid ${built} blocks of dirt path`, status: "done", x: Math.floor(target.x), z: Math.floor(target.z) });
    }
    return stuck ? `walked (${stuck} shortcuts)` : "walked";
  },
  async buildPathAlong(cells) {
    let n = 0;
    for (const c of cells) {
      if (!D.insideCity(c.x, c.z) || D.freeRoam(c.x, c.z)) continue;
      const ground = D.team.blockAt(c.x, c.y - 1, c.z), feet = D.team.blockAt(c.x, c.y, c.z);
      if (!ground || !feet || !/^(grass_block|dirt|coarse_dirt|podzol)$/.test(ground.name) || feet.name !== "air") continue;
      let roofed = false;
      for (let dy = 2; dy <= 6; dy++) { const a = D.team.blockAt(c.x, c.y + dy, c.z); if (a && !/^(air|light)$/.test(a.name)) { roofed = true; break; } }
      if (roofed) continue;
      this.bot.swingArm();
      await rcon(`setblock ${c.x} ${c.y - 1} ${c.z} minecraft:dirt_path`);
      D.routes.setCost(c.x, c.z, 1);
      const pj = readJSON(DATA("paths.json"), { cells: [] });
      pj.cells.push([c.x, c.y - 1, c.z]);
      writeJSON(DATA("paths.json"), pj);
      n++;
    }
    return n;
  },
  async goHome() {
    const home = D.state.houses[this.name];
    if (!home) return;
    const e = D.houseEntrance(home);
    await this.walkRoute({ x: e.x + 0.5, y: e.y, z: e.z + 0.5 });
  },
  async guide(player) {
    const home = D.state.houses[this.name];
    if (!home) return this.say("I don't have a house yet, sorry!");
    const e = D.houseEntrance(home);
    await this.comeToPlayer(player);
    await this.say(`Follow me, ${player}! My house is at ${e.x} ${e.y} ${e.z}.`);
    await this.walkRoute({ x: e.x + 0.5, y: e.y, z: e.z + 0.5 }, { player });
    await this.say(`Here we are, welcome to my home ${player}!`);
  },
  resolveArea(query) {
    const q = String(query ?? "").toLowerCase();
    const floorWord = { first: 1, ground: 1, second: 2, third: 3, fourth: 4, fifth: 5, top: 99 };
    let floor = q.match(/\b(\d+)(?:st|nd|rd|th)?\s*floor\b|\bfloor\s*(\d+)\b/);
    let floorN = floor ? Number(floor[1] ?? floor[2]) : null;
    for (const [w, n] of Object.entries(floorWord)) if (new RegExp(`\\b${w}\\s+floor\\b`).test(q)) floorN = n;
    const areas = D.areas();
    const loc = Object.keys(areas).find((k) => q.includes(k) || (areas[k].aliases ?? []).some((a) => q.includes(a)));
    if (!loc) return null;
    const list = areas[loc].areas;
    let areaKey = null;
    if (floorN !== null) {
      const floors = Object.keys(list).filter((k) => /floor/.test(k));
      areaKey = floorN === 99 ? floors[floors.length - 1] : floors.find((k) => Number(k.match(/\d+/)?.[0]) === floorN) ?? null;
    }
    areaKey ??= Object.keys(list).find((k) => k !== "entrance" && q.includes(k));
    areaKey ??= Object.keys(list).find((k) => (list[k].aliases ?? []).some((al) => q.includes(al)));
    if (!areaKey && /\b(center|centre|middle|inside|in the)\b/.test(q)) areaKey = Object.keys(list).find((k) => /pitch|center|centre|hall|inside|main|saloon|deck/.test(k)) ?? null;
    if (!areaKey) return null;
    return { loc, areaKey, entrance: list.entrance, target: list[areaKey] };
  },
  async gotoArea(area, player) {
    this._walking = (this._walking ?? 0) + 1;
    try { return await this.gotoAreaInner(area, player); } finally { this._walking--; }
  },
  async gotoAreaInner(area, player) {
    const { loc, areaKey, entrance, target } = area;
    if (player) { await this.comeToPlayer(player); await this.say(`Follow me to the ${loc}, ${areaKey}!`); }
    if (entrance) await this.walkRoute({ x: entrance.x + 0.5, y: entrance.y, z: entrance.z + 0.5 }, { player, noPaths: D.freeRoam(entrance.x, entrance.z) });
    const key = `${loc}#${areaKey}`;
    const known = target.via ?? D.routes.cache[key];
    const trail = [];
    const sampler = setInterval(() => { const p = this.bot.entity?.position; if (p) trail.push({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }); }, 700);
    try {
      if (Array.isArray(known)) {
        for (const p of known) {
          if (this.cancel) return;
          await this.openDoorsToward(p);   // doors on the way are opened first, so the route can go through them
          let ok = await withTimeout(this.bot.pathfinder.goto(new goals.GoalNear(p.x + 0.5, p.y, p.z + 0.5, 1)), 8000).then(() => true).catch(() => false);
          if (!ok) { this.bot.pathfinder.setGoal(null); if (await this.openDoorsToward(p)) ok = await withTimeout(this.bot.pathfinder.goto(new goals.GoalNear(p.x + 0.5, p.y, p.z + 0.5, 1)), 8000).then(() => true).catch(() => false); }
          if (!ok) { this.bot.pathfinder.setGoal(null); log(this.name, `couldn't walk to ${key} step ${p.x} ${p.y} ${p.z} - hopped`); await rcon(`tp ${this.name} ${p.x + 0.5} ${p.y} ${p.z + 0.5}`); }
        }
      }
      await this.openDoorsToward(target);
      let ok = await withTimeout(this.bot.pathfinder.goto(new goals.GoalNear(target.x + 0.5, target.y, target.z + 0.5, 1)), 45000).then(() => true).catch(() => false);
      if (!ok) { this.bot.pathfinder.setGoal(null); if (await this.openDoorsToward(target)) ok = await withTimeout(this.bot.pathfinder.goto(new goals.GoalNear(target.x + 0.5, target.y, target.z + 0.5, 1)), 30000).then(() => true).catch(() => false); }
      if (!ok) { this.bot.pathfinder.setGoal(null); log(this.name, `couldn't walk the last stretch to ${key} - hopped`); await rcon(`tp ${this.name} ${target.x + 0.5} ${target.y} ${target.z + 0.5}`); }
      else if (!known && trail.length > 3) {
        const pts = trail.filter((p, i) => i === 0 || flat(p, trail[i - 1]) >= 3 || p.y !== trail[i - 1].y);
        D.routes.cache[key] = pts;
        D.saveRoutes();
        log(this.name, `learned the walking route to ${key} (${pts.length} points)`);
      }
    } finally { clearInterval(sampler); }
    if (player) await this.say(`Here we are: the ${loc}, ${areaKey}!`);
  },
  async gotoPlace(query, player) {
    const area = this.resolveArea(query);
    if (area) return this.gotoArea(area, player);
    const hit = D.findPlace(query);
    if (!hit) { await this.say(`I don't know where "${query}" is yet. Stand there and say "${this.name} remember this as ${query}".`); return; }
    const [name, p] = hit;
    const target = { x: p.x + 0.5, y: p.y, z: p.z + 0.5 };
    if (player) {
      await this.comeToPlayer(player);
      await this.say(`Follow me to the ${name}!`);
      await this.walkRoute(target, { player, noPaths: D.freeRoam(p.x, p.z) });
      await this.say(`Here we are at the ${name}!`);
      return;
    }
    await this.say(`Heading to the ${name}.`);
    await this.walkRoute(target, { noPaths: D.freeRoam(p.x, p.z) });
  },
  async follow(t) {
    const raw = String(t?.text ?? "").toLowerCase().replace(/^(me|us)$/, "");
    const targetName = !raw ? t.player
      : (D.team.get(raw)?.name ?? Object.keys(this.bot.players).find((n) => n.toLowerCase() === raw || n.toLowerCase().startsWith(raw)) ?? t.player);
    if (targetName === this.name) return this.say("I can't follow myself, silly!");
    this.busy = { label: `following ${targetName}` };
    if (targetName !== t.player) await this.say(`Okay, following ${targetName}!`);
    const until = Date.now() + 15 * 60000;
    while (!this.cancel && Date.now() < until) {
      const ent = this.bot.players[targetName]?.entity;
      if (!ent) {
        const who = await locate(targetName);
        if (!who) { await this.say(`I lost track of ${targetName}.`); break; }
        await this.walkRoute(this.behindOf(who), { noPaths: true });
        continue;
      }
      const yaw = ent.yaw ?? 0;
      this.bot.pathfinder.setGoal(new goals.GoalFollow(ent, 2), true);
      await sleep(1000);
    }
    this.bot.pathfinder.setGoal(null);
  },
  behindOf(who) {
    const f = dir(who.yaw, 0);
    return { x: who.x - f.x * 2, y: who.y, z: who.z - f.z * 2 };
  },
  async wander() {
    const main = D.behaviors.mainPlaces;
    const all = D.allPlaces();
    const k = main[Math.floor(Math.random() * main.length)];
    const p = all[k];
    if (!p || flat(p, this.bot.entity.position) > 200) return;
    await this.walkRoute({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 }, { noPaths: D.freeRoam(p.x, p.z) });
    await this.settle();
    this.discoverPlacesFromSigns();
  },
  // A path from my house (or the nearest road) to the player, along the route planner, laying dirt path on lawns.
  async layPath(player) {
    const who = await locate(player);
    if (!who) return this.say(`I can't find you, ${player}.`);
    const home = D.state.houses[this.name];
    const from = home ? D.houseEntrance(home) : this.bot.entity.position;
    await this.walkRoute({ x: from.x + 0.5, y: from.y, z: from.z + 0.5 }, { noPaths: true });
    await this.say(`On it, laying a path from ${home ? "my house" : "here"} to you.`);
    await this.walkRoute({ x: who.x, y: who.y, z: who.z });
    await this.say("Path's done!");
  },

  // ================= body language =================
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

  // ================= teamwork =================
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

  // ================= pets, animals, gardens, friends =================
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

  // ================= crafting, cooking, baking =================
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

  // ================= sleep (so the players can skip the night) =================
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
          // someone else sleeps here: mark it theirs, try another free bed first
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

  // Items come out of the storehouse; only essentials (or with the player's OK) may be summoned.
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

  // ================= upkeep: paths, doors and door labels =================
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

  // ================= city works: paths, reroutes, moves, undo (all registered, labels + directions refreshed) =================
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
  async todoTask(t) {
    const msg = String(t.message ?? t.text ?? "");
    const m = msg.toLowerCase();
    const player = t.player && !D.team.get(t.player)?.bot ? t.player : null;
    const add = msg.match(/\b(?:add|put)\s+(.+?)\s+(?:to|on|in)\s+(?:the\s+|our\s+)?(?:to[- ]?do|todo)(?:\s+list)?/i) ?? msg.match(/(?:to[- ]?do|todo)(?:\s+list)?\s*[:,-]\s*(.+)$/i);
    if (add && player) {
      const first = add[1].split(/\s+/)[0];
      const assignee = D.team.get(first)?.name ?? null;
      const item = D.todo.add(add[1].replace(/^(for )?(qwen|laguna|gemini)\s*(to\s+)?/i, "").trim(), player, { assignee });
      return this.say(`Added #${item.id} "${item.text}" to the to-do list${assignee ? ` for ${assignee}` : ""}. The first free one of us picks it up and we keep the list updated.`);
    }
    const rest = m.replace(/^.*?\b(done|finished|complete|cancel|remove|delete|drop)\b/, "");
    const it = D.todo.find(rest);
    if (/\b(cancel|remove|delete|drop)\b/.test(m) && it) { D.todo.update(it.id, { status: "cancelled" }, `cancelled by ${player ?? this.name}`); return this.say(`Took #${it.id} "${it.text}" off the list.`); }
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
    await this.handleRequest(item.by, item.text, { depth: 1, fromTodo: item.id });
    // the tasks it queued run next; this check runs after them and records the outcome
    this.enqueue({ type: "todocheck", item: item.id, started, duty: true });
    return `to-do #${item.id} started`;
  },
  todoCheck(t) {
    const item = D.todo.get(t.item);
    if (!item) return;
    const started = t.started;
    const mine = D.team.work.entries.filter((w) => w.by === this.name && w.started >= started && w.type !== "todo");
    const last = mine.at(-1);
    const failed = last && ["failed", "stopped"].includes(last.status);
    const nothing = !mine.length;
    D.todo.update(item.id, { status: failed || nothing ? "blocked" : "done", finished: new Date().toISOString() },
      failed ? `${this.name}: ${last.result ?? last.status}` : nothing ? `${this.name} wasn't sure how to do it - please say it more explicitly` : `${this.name} finished${last?.result ? `: ${String(last.result).slice(0, 80)}` : ""}`);
    this.todoItem = null;
    if (D.team.humans().length) this.say(failed || nothing ? `To-do #${item.id} is blocked: ${failed ? last.result ?? "it didn't work" : "I wasn't sure how to do it - please say it more explicitly"}.` : `To-do #${item.id} "${item.text}" is done.`).catch(() => {});
    return failed || nothing ? `to-do #${item.id} blocked` : `to-do #${item.id} done`;
  },

  // ================= getting unstuck: water, falls, death, no path =================
  async rescueTick() {
    const bot = this.bot;
    if (!bot?.entity || this.sleepingNow || this.playing || this._rescuing || D.carts?.active) return;
    const p = bot.entity.position, now = Date.now();
    // remember what the pathfinder says, so "stuck" means it really found no way
    if (!bot._rescueEvents) {
      bot._rescueEvents = true;
      bot.on("path_update", (r) => { if (r.status === "noPath" || r.status === "timeout") this._noPathAt = Date.now(); else if (r.status === "success") this._noPathAt = null; });
      bot.on("goal_reached", () => { this._noPathAt = null; });
    }
    const feet = bot.blockAt(p.floored());
    const wet = bot.entity.isInWater || /^(water|kelp|kelp_plant|seagrass|tall_seagrass|bubble_column)$/.test(feet?.name ?? "");
    this._wetSince = wet ? (this._wetSince ?? now) : null;
    this._lowSince = p.y < 62 ? (this._lowSince ?? now) : null;
    // progress = moved at least 2 blocks
    if (!this._progress || p.distanceTo(this._progress.pos) >= 2) this._progress = { pos: p.clone(), at: now };
    const still = now - this._progress.at;
    const goal = bot.pathfinder?.goal;
    const atGoal = goal && typeof goal.isEnd === "function" ? (() => { try { return goal.isEnd(p.floored()); } catch { return false; } })() : false;
    let reason = null;
    if (this.diedAt && now - this.diedAt > 2500) reason = "died";
    else if (this._wetSince && now - this._wetSince > 25000 && still > 25000) reason = "fell into the water and couldn't get out";
    else if (p.y < 50 && this._lowSince && now - this._lowSince > 10000) reason = "fell down a hole";
    else if (this._lowSince && now - this._lowSince > 30000 && still > 30000 && goal) reason = "fell down somewhere with no way out";
    else if (!this._walking && goal && !atGoal && this._noPathAt && now - this._noPathAt < 90000 && still > 90000) reason = "got stuck with no way to walk on";
    if (reason) await this.rescueHome(reason);
  },
  async rescueHome(reason) {
    this._rescuing = true;
    try {
      const home = D.state.houses[this.name];
      const e = home ? D.houseEntrance(home) : D.state.playerHome;
      this.bot.pathfinder?.setGoal(null);
      await rcon(`tp ${this.name} ${e.x + 0.5} ${e.y} ${e.z + 0.5}`);
      log(this.name, `rescued (${reason}) - back at home`);
      D.team.addWork({ by: this.name, type: "rescue", label: `${reason}, went back home`, status: "done", x: e.x, z: e.z });
      this._rescues = [...(this._rescues ?? []), Date.now()].filter((t) => Date.now() - t < 5 * 60000);
      // the same job keeps getting us stuck: give it up instead of looping
      if (this._rescues.length >= 2 && this.running) this.cancel = true;
      const forPlayer = this.current && this.current.requestedAt && !this.current.duty && !this.current.agenda && this.current.player;
      if ((forPlayer || reason === "died") && D.team.humans().length && Date.now() - (this._rescueSaid ?? 0) > 120000) {
        this._rescueSaid = Date.now();
        await this.say(`I ${reason}, so I went back to my house.${this.cancel ? " I stopped that job - ask me again if you still need it." : ""}`);
      }
      this.diedAt = null; this._wetSince = null; this._lowSince = null; this._progress = null; this._noPathAt = null;
      await this.settle();
    } finally { this._rescuing = false; }
  },

  // ================= hands, tools, scaffolding, doors =================
  async hold(item) {
    if (!this.bot?.entity) return;
    await rcon(`item replace entity ${this.name} weapon.mainhand with minecraft:${item ?? "air"}`);
  },
  // Reaching somewhere high: put up a scaffolding column beside the spot and climb it (reused while working nearby).
  async reachUp(x, y, z) {
    const me = this.bot.entity?.position;
    if (!me) return false;
    const s = this.scaffold;
    if (s && Math.abs(s.x - x) <= 5 && Math.abs(s.z - z) <= 5 && y >= s.top - 1 && y <= s.top + 5) return true;
    if (y - me.y <= 4 && Math.hypot(x + 0.5 - me.x, z + 0.5 - me.z) <= 5 && !s) return false;
    if (s && Math.abs(s.x - x) <= 5 && Math.abs(s.z - z) <= 5 && y > s.top + 5) {
      // keep climbing the same column
      const newTop = y - 2;
      await this.hold("scaffolding");
      for (let yy = s.top + 1; yy <= newTop; yy++) {
        const b = D.team.blockAt(s.x, yy, s.z);
        if (b && !/^(air|light|cave_air)$/.test(b.name)) break;
        await rcon(`setblock ${s.x} ${yy} ${s.z} minecraft:scaffolding`);
        await rcon(`tp ${this.name} ${s.x + 0.5} ${yy + 1} ${s.z + 0.5}`);
        s.top = yy;
        await sleep(120);
      }
      await rcon(`playsound minecraft:block.scaffolding.place block @a ${s.x} ${s.top} ${s.z} 1 1`);
      return true;
    }
    if (s) await this.dropScaffold();
    const ring = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1], [2, 0], [-2, 0], [0, 2], [0, -2]];
    for (const [dx, dz] of ring) {
      const sx = x + dx, sz = z + dz, top = y - 2;
      let gy = null;
      for (let yy = top; yy >= top - 40; yy--) { const b = D.team.blockAt(sx, yy, sz); if (!b) break; if (b.boundingBox === "block" && b.name !== "scaffolding") { gy = yy; break; } }
      if (gy === null || top - gy < 2) continue;
      let clear = true;
      for (let yy = gy + 1; yy <= top + 2; yy++) { const b = D.team.blockAt(sx, yy, sz); if (!b || !/^(air|light|cave_air|short_grass|tall_grass)$/.test(b.name) || D.blocksDoorway(sx, yy, sz)) { clear = false; break; } }
      if (!clear) continue;
      await this.hold("scaffolding");
      for (let yy = gy + 1; yy <= top; yy++) {
        await rcon(`setblock ${sx} ${yy} ${sz} minecraft:scaffolding`);
        if ((yy - gy) % 2 === 0 || yy === top) await rcon(`tp ${this.name} ${sx + 0.5} ${yy + 1} ${sz + 0.5}`);
        this.bot.swingArm();
        await sleep(150);
      }
      await rcon(`playsound minecraft:block.scaffolding.place block @a ${sx} ${top} ${sz} 1 1`);
      await rcon(`tp ${this.name} ${sx + 0.5} ${top + 1} ${sz + 0.5} facing ${x + 0.5} ${y + 0.5} ${z + 0.5}`);
      this.scaffold = { x: sx, z: sz, bottom: gy + 1, top };
      log(this.name, `climbed a scaffolding tower at ${sx} ${sz} (${top - gy} high)`);
      return true;
    }
    return false;
  },
  // A scaffolding tower at a fixed column that grows to feetY; the NPC stands on top. False if the column is blocked.
  async climbScaffold(x, z, feetY) {
    const s = this.scaffold;
    if (s && (s.x !== x || s.z !== z)) await this.dropScaffold();
    let cur = this.scaffold;
    if (!cur) {
      let gy = null;
      for (let yy = feetY; yy >= feetY - 60; yy--) { const b = D.team.blockAt(x, yy, z); if (!b) return false; if (b.boundingBox === "block" && b.name !== "scaffolding") { gy = yy; break; } }
      if (gy === null) return false;
      cur = { x, z, bottom: gy + 1, top: gy };
    }
    const top = feetY - 1;
    if (top <= cur.top) { await rcon(`tp ${this.name} ${x + 0.5} ${cur.top + 1} ${z + 0.5}`); return true; }
    for (let yy = cur.top + 1; yy <= top; yy++) {
      const b = D.team.blockAt(x, yy, z);
      if (b && !/^(air|light|cave_air|short_grass|tall_grass|scaffolding)$/.test(b.name)) { if (!this.scaffold && cur.top < cur.bottom) return false; break; }
      if (D.blocksDoorway(x, yy, z)) return false;
    }
    this.bot.creative?.stopFlying?.();
    await this.hold("scaffolding");
    this.scaffold = cur;
    for (let yy = cur.top + 1; yy <= top; yy++) {
      await rcon(`setblock ${x} ${yy} ${z} minecraft:scaffolding keep`);
      cur.top = yy;
      if ((yy - cur.bottom) % 2 === 1 || yy === top) await rcon(`tp ${this.name} ${x + 0.5} ${yy + 1} ${z + 0.5}`);
      this.bot.swingArm();
      await sleep(120);
    }
    await rcon(`playsound minecraft:block.scaffolding.place block @a ${x} ${cur.top} ${z} 1 1`);
    return true;
  },
  async dropScaffold() {
    const s = this.scaffold;
    if (!s) return;
    this.scaffold = null;
    for (let yy = s.top; yy >= s.bottom; yy--) {
      await rcon(`tp ${this.name} ${s.x + 0.5} ${Math.max(s.bottom, yy - 1)} ${s.z + 0.5}`);
      await rcon(`fill ${s.x} ${yy} ${s.z} ${s.x} ${yy} ${s.z} minecraft:air replace minecraft:scaffolding`);
      if (yy % 2 === 0) this.bot.swingArm();
      await sleep(100);
    }
    await rcon(`playsound minecraft:block.scaffolding.break block @a ${s.x} ${s.bottom} ${s.z} 1 1`);
    await this.hold("air");
  },
  // Open wooden doors in front of us while walking, close them again once we're through.
  async doorAssist() {
    const bot = this.bot;
    if (!bot?.entity || this.sleepingNow || this._doorBusy) return;
    this._doorBusy = true;
    try {
      this.openedDoors ??= new Map();
      const me = bot.entity.position;
      for (const [k, p] of this.openedDoors) {
        if (me.distanceTo(p) < 3.5 || bot.pathfinder?.goal) continue;
        const b = bot.blockAt(p);
        if (b && /_door$/.test(b.name) && String(b.getProperties().open) === "true") {
          if (me.distanceTo(p) <= 4.5) await bot.activateBlock(b).catch(() => {});
          else await rcon(`setblock ${p.x} ${p.y} ${p.z} ${b.name}[${Object.entries({ ...b.getProperties(), open: false }).map(([a, v]) => `${a}=${v}`).join(",")}]`);
        }
        this.openedDoors.delete(k);
      }
      for (const [k, d] of this.rconDoors ?? []) {
        if (bot.pathfinder?.goal || Math.hypot(d.x + 0.5 - me.x, d.z + 0.5 - me.z) < 3.5) continue;
        await rcon(`execute if block ${d.x} ${d.y} ${d.z} #minecraft:wooden_doors[open=true] run setblock ${d.x} ${d.y + 1} ${d.z} ${d.upper.replace(/open=true/, "open=false")}`);
        await rcon(`execute if block ${d.x} ${d.y} ${d.z} #minecraft:wooden_doors[open=true] run setblock ${d.x} ${d.y} ${d.z} ${d.lower.replace(/open=true/, "open=false")}`);
        this.rconDoors.delete(k);
      }
      if (!bot.pathfinder?.isMoving?.()) return;
      this._doorIds ??= Object.values(bot.registry.blocksByName).filter((b) => /_door$/.test(b.name) && b.name !== "iron_door").map((b) => b.id);
      const v = bot.entity.velocity;
      const f = Math.hypot(v.x, v.z) > 0.02 ? { x: v.x, z: v.z } : { x: -Math.sin(bot.entity.yaw), z: -Math.cos(bot.entity.yaw) };
      for (const p of bot.findBlocks({ matching: this._doorIds, maxDistance: 2.5, count: 4 })) {
        const b = bot.blockAt(p);
        if (!b || this.rconDoors?.has(`${p.x},${p.y},${p.z}`)) continue;
        const props = b.getProperties();
        if (String(props.half) !== "lower" || String(props.open) === "true") continue;
        if ((p.x + 0.5 - me.x) * f.x + (p.z + 0.5 - me.z) * f.z <= 0) continue;
        await bot.activateBlock(b).catch(() => {});
        this.openedDoors.set(`${p.x},${p.y},${p.z}`, p);
      }
    } finally { this._doorBusy = false; }
  },
  // A closed wooden door between us and where we're going: walk up to it and open it (the pathfinder treats closed
  // doors as walls). Uses the shared door table and the door's exact block state, so it never guesses.
  async openDoorsToward(target) {
    const bot = this.bot;
    if (!bot?.entity) return 0;
    const me = bot.entity.position;
    const tv = { x: target.x - me.x, z: target.z - me.z }, tl = Math.hypot(tv.x, tv.z) || 1;
    const doors = readJSON(DATA("doors.json"), { doors: [] }).doors
      .filter((d) => d.upper && Math.abs(d.y - me.y) <= 2 && Math.hypot(d.x + 0.5 - me.x, d.z + 0.5 - me.z) <= 7)
      .filter((d) => ((d.x + 0.5 - me.x) * tv.x + (d.z + 0.5 - me.z) * tv.z) / tl > -0.5 && Math.hypot(target.x - d.x, target.z - d.z) <= tl + 2)
      .sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z));
    let opened = 0;
    for (const d of doors) {
      const closed = await rcon(`execute if block ${d.x} ${d.y} ${d.z} #minecraft:wooden_doors[open=false]`);
      const between = this.doorBetween(d, me, target);
      if (!between) continue;   // only doors we actually have to walk through
      if (!closed || !/passed/i.test(closed)) { if (between) { await this.passDoor(d); opened++; } continue; }
      if (Math.hypot(d.x + 0.5 - me.x, d.z + 0.5 - me.z) > 5) await withTimeout(bot.pathfinder.goto(new goals.GoalNear(d.x + 0.5, d.y, d.z + 0.5, 2)), 8000).catch(() => bot.pathfinder.setGoal(null));
      await bot.lookAt(new Vec3(d.x + 0.5, d.y + 1, d.z + 0.5), true).catch(() => {});
      bot.swingArm();
      const openState = (s) => s.replace(/open=false/, "open=true");
      await rcon(`setblock ${d.x} ${d.y + 1} ${d.z} ${openState(d.upper)}`);
      await rcon(`setblock ${d.x} ${d.y} ${d.z} ${openState(d.lower)}`);
      await rcon(`playsound minecraft:block.wooden_door.open block @a ${d.x} ${d.y} ${d.z} 1 1`);
      this.rconDoors ??= new Map();
      this.rconDoors.set(`${d.x},${d.y},${d.z}`, d);
      log(this.name, `opened the door at ${d.x} ${d.y} ${d.z}`);
      opened++;
      await sleep(350);
      if (between) await this.passDoor(d);
    }
    return opened;
  },
  // is this doorway between us and the target (we're on one side of it, the target on the other)?
  doorBetween(d, me, target) {
    const ax = /north|south/.test(String(d.facing)) ? [0, 1] : [1, 0];
    const s1 = (me.x - (d.x + 0.5)) * ax[0] + (me.z - (d.z + 0.5)) * ax[1];
    const s2 = (target.x + 0.5 - (d.x + 0.5)) * ax[0] + (target.z + 0.5 - (d.z + 0.5)) * ax[1];
    return Math.sign(s1) !== Math.sign(s2) && Math.abs(s1) < 8;
  },
  // walk through an open doorway like a player: line up in front of it, face through, step across
  async passDoor(d) {
    const bot = this.bot;
    const ax = /north|south/.test(String(d.facing)) ? [0, 1] : [1, 0];
    const me = bot.entity.position;
    const side = ((me.x - (d.x + 0.5)) * ax[0] + (me.z - (d.z + 0.5)) * ax[1]) >= 0 ? 1 : -1;
    const near = { x: d.x + 0.5 + ax[0] * side * 1.3, z: d.z + 0.5 + ax[1] * side * 1.3 };
    const far = { x: d.x + 0.5 - ax[0] * side * 1.5, z: d.z + 0.5 - ax[1] * side * 1.5 };
    await withTimeout(bot.pathfinder.goto(new goals.GoalNear(near.x, d.y, near.z, 0.9)), 8000).catch(() => bot.pathfinder.setGoal(null));
    bot.pathfinder.setGoal(null);
    await bot.lookAt(new Vec3(far.x, d.y + 1.6, far.z), true).catch(() => {});
    bot.setControlState("forward", true);
    const until = Date.now() + 3000;
    while (Date.now() < until && Math.hypot(bot.entity.position.x - far.x, bot.entity.position.z - far.z) > 0.6) {
      await bot.lookAt(new Vec3(far.x, d.y + 1.6, far.z), true).catch(() => {});
      await sleep(100);
    }
    bot.setControlState("forward", false);
    const through = Math.sign((bot.entity.position.x - (d.x + 0.5)) * ax[0] + (bot.entity.position.z - (d.z + 0.5)) * ax[1]) !== side;
    log(this.name, through ? `walked through the door at ${d.x} ${d.y} ${d.z}` : `couldn't get through the door at ${d.x} ${d.y} ${d.z}`);
    return through;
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

  // ================= animals on request =================
  async animalAction(t) {
    const { FOOD, TAME_ITEM, TAMEABLE } = require("./animals");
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

  // ================= agenda =================
  agendaSlot(t) {
    return this.agendaFor().find((s) => t >= s.from && t < s.to) ?? null;
  },
};

// Task handlers for the new task types (anything else falls back to the original bots.js runTask).
const EXTRA = {
  // Player-requested server commands, limited to a safe list. Only humans can ask (never another NPC).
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
      else if (hit) { await rcon(`tp ${tpm[1]} ${hit[1].x + 0.5} ${hit[1].y} ${hit[1].z + 0.5}`); done.push(`teleported ${tpm[1]} to the ${hit[0]}`); }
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
  maintenance(t) { this.busy = { label: "repairing paths, doors and door labels" }; return this.maintenance(t); },
  path(t) { return this.pathTask(t); },
  reroute(t) { return this.rerouteTask(t); },
  move(t) { return this.moveTask(t); },
  undo(t) { return this.undoTask(t); },
  todo(t) { return t.item ? this.workTodo(D.todo.get(t.item)) : this.todoTask(t); },
  todocheck(t) { return this.todoCheck(t); },
  review(t) { return this.review(t); },
  async ops(t) {
    if (this.name !== D.behaviors.roles?.boss) return this.say(`Only ${D.behaviors.roles?.boss} can run operations.`);
    const out = await D.ops.run(this.name, t.text, { confirmed: !!t.confirmed });
    if (out === "NEEDS_CONFIRMATION") { this.pending ??= {}; this.pending[t.player] = { task: { ...t, type: "ops" }, at: Date.now() }; return this.say("That will restart all of us bots for about a minute. Should I do it? Say yes or no."); }
    return this.say(out.replace(/\n/g, " | ").slice(0, 700));
  },
  // A random social visit: walk over to a player, say hi, dance a little, chat about what they're looking at, then leave.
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
  // to-do jobs and adjust the helpers' agendas. The boss only takes a job itself when a helper failed at it.
  async review(t) {
    const B = D.behaviors.boss ?? {};
    const helpers = D.team.online().filter((m) => m !== this && !m.cfg.paid);
    this.busy = { label: "reviewing the town's work" };
    const AGENDA_DO = ["garden", "animals", "farm", "storehouse", "craft", "bake", "rounds", "home", "visit", "wander"];
    const blocked = D.todo.data.items.filter((i) => i.status === "blocked");
    const failed = D.team.work.entries.filter((w) => ["failed", "stopped"].includes(w.status) && Date.now() - w.started < 3 * 3600000).slice(-8).map((w) => `${w.by}: ${w.label} (${w.status}${w.result ? `: ${String(w.result).slice(0, 60)}` : ""})`);
    const facts = {
      time: await D.dayTime(), humansOnline: D.team.humans(), recentWork: D.team.recentWork(30), todoOpen: D.todo.text(12),
      todoBlocked: blocked.map((i) => `#${i.id} ${i.text} (${i.assignee}: ${i.notes?.at(-1) ?? ""})`), failedWork: failed,
      rescues: D.team.work.entries.filter((w) => w.type === "rescue").slice(-5).map((w) => `${w.by}: ${w.label}`),
      agendas: Object.fromEntries(helpers.map((m) => [m.name, m.agendaFor().map((s) => `${s.from}-${s.to} ${s.label} (${s.do})`)])),
      stock: D.inventory.summary(25), gazette: D.news.historyText(3),
    };
    // 1. ask the helpers for advice (their own, cheaper models)
    const advice = {};
    for (const h of helpers) {
      try {
        advice[h.name] = (await chatLLM(h.cfg.llm, `You are ${h.name}, ${h.cfg.personality}. ${this.name} is the boss of the town's AI team and asks your advice. Give at most 2 short, practical suggestions (what needs doing, what's going wrong, what you'd like to work on). Plain text, under 300 characters.`,
          JSON.stringify(facts), { maxTokens: 300, timeoutMs: 60000 })).replace(/\s+/g, " ").trim().slice(0, 400);
      } catch { advice[h.name] = "(no answer)"; }
    }
    // 2. the boss decides
    let plan = null, raw = "";
    try {
      raw = await chatLLM({ ...this.cfg.llm, model: B.model ?? this.cfg.llm.model },
        `You are ${this.name}, the boss and mayor of an AI-run family Minecraft town. Your helpers are ${helpers.map((h) => h.name).join(" and ")} (cheap models; Qwen writes the status reports and the Gazette, Laguna does most chores). ` +
        `Check the work, use your helpers' advice, and output ONLY JSON: {"summary": "<one friendly sentence for the players>", "assign": [{"npc": "<helper name or ${this.name}>", "task": "<one concrete request in plain words, like a player would ask>"}], "agenda": {"<helper name>": [{"from": <tick 0-24000>, "to": <tick>, "label": "<short>", "do": "<one of ${AGENDA_DO.join("|")}>"}]}}. ` +
        `Rules: at most 4 assignments; never start new buildings, designs, reroutes, moves or demolitions unless a player asked for them (chores, repairs, workstations, labels, farming and tidying are fine); assign ${this.name} ONLY to redo a job a helper failed or that is blocked; don't repeat work done in the last hour; only change an agenda if it clearly helps (omit "agenda" otherwise); agenda slots must cover the day in order (0-12500) and night is always sleep.`,
        `Facts: ${JSON.stringify(facts)}\nHelpers' advice: ${JSON.stringify(advice)}`, { maxTokens: 1500, timeoutMs: 120000 });
      plan = JSON.parse(raw.replace(/^[^{]*/, "").replace(/[^}]*$/, ""));
    } catch (e) { log(this.name, "review plan failed:", e.message, raw.slice(0, 200)); }
    if (!plan) return "review failed";
    // 3. apply: to-do jobs with an assignee, validated agendas
    const names = new Set([this.name, ...helpers.map((h) => h.name)]);
    const failedTexts = [...blocked.map((i) => i.text.toLowerCase()), ...failed.map((f) => f.toLowerCase())];
    const assigned = [];
    for (const a of (plan.assign ?? []).slice(0, 4)) {
      if (!names.has(a.npc) || !a.task) continue;
      const task = String(a.task).slice(0, 180);
      // big world changes (new buildings, redesigns, reroutes, moving or removing things) only happen when a player asked for them
      const big = /\b(build|design|construct|library|tower|mansion|house|castle|bridge|reroute|move|demolish|undo|destroy|tear down|remove)\b/i.test(task);
      const playerAsked = D.todo.data.items.some((i) => !/boss/.test(i.by) && i.status !== "cancelled" && task.toLowerCase().split(/\W+/).filter((w) => w.length > 4).some((w) => i.text.toLowerCase().includes(w)));
      if (big && !playerAsked) { log(this.name, `review: skipped "${task}" (big change nobody asked for)`); continue; }
      if (a.npc === this.name && !failedTexts.some((f) => f.includes(task.toLowerCase().slice(0, 20)) || task.toLowerCase().includes(f.slice(0, 20)))) {
        const fallback = helpers[0]?.name; if (!fallback) continue; a.npc = fallback;   // the boss only takes failed/blocked work
      }
      if (D.todo.open().some((i) => i.text.toLowerCase() === task.toLowerCase())) continue;
      const item = D.todo.add(task, `${this.name} (boss)`, { assignee: a.npc });
      assigned.push(`#${item.id} ${a.npc}: ${task}`);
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
      const night = (D.behaviors.agenda[npc] ?? D.behaviors.agenda.default).filter((s) => s.do === "sleep");
      D.behaviors.agenda[npc] = [...clean.filter((s) => s.to <= 12500), ...night];
      agendaChanges.push(npc);
    }
    if (agendaChanges.length) D.saveBehaviors();
    const record = { at: new Date().toISOString(), by: this.name, summary: String(plan.summary ?? "").slice(0, 300), advice, assigned, agendaChanges };
    D.news.data.reviews = [...(D.news.data.reviews ?? []), record].slice(-48);
    D.news.save();
    D.team.addWork({ by: this.name, type: "review", label: `boss review: ${assigned.length} jobs assigned${agendaChanges.length ? `, agenda updated for ${agendaChanges.join(", ")}` : ""}`, status: "done" });
    if (D.team.humans().length) await this.say(`Team check-in: ${record.summary}${assigned.length ? ` Jobs: ${assigned.map((s) => s.replace(/^#\d+ /, "")).join("; ")}.` : ""}${agendaChanges.length ? ` I adjusted ${agendaChanges.join(" and ")}'s agenda.` : ""}`);
    return `review: ${assigned.length} assigned`;
  },
  // Gemini (main brain) gives the mayor advice every few hours from the town's real state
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
      text = await chatLLM(llm, `You are ${this.name}, the main brain of an AI-run Minecraft town. Give ${mayor?.name ?? "the mayor"} (a cheaper model who runs the town and delegates chores) short, practical advice for the next ${cfg.everyHours ?? 6} hours: at most 4 bullet points on priorities, what to delegate to whom (Laguna for chores; Gemini only for complicated jobs), problems you notice (stuck NPCs, shortages, unfinished to-dos) and one idea the kids would enjoy. Use only the facts. Plain text, under 700 characters.`,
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
  },
  signposts(t) { this.busy = { label: "updating street names and signposts" }; return D.works.refreshStreets({}).then((s) => D.works.refreshSignposts().then((r) => this.say(`Street signs: ${s.total} streets (${s.named.length} newly named). Direction signposts at ${r.posts} intersections.`))); },
  repair(t) { this.busy = { label: "repairing doors, paths and labels" }; return this.maintenance(t); },
  animal(t) { this.busy = { label: `looking after an animal for ${t.player}` }; return this.animalAction(t); },
  carts(t) { this.busy = { label: "clearing empty minecarts off the tracks" }; return this.cleanCarts(t); },
  relabel(t) { this.busy = { label: "putting up door labels" }; return this.makeLabels(); },
  makelabels(t) { this.busy = { label: "putting up door labels" }; return this.makeLabels(); },
  topath(t) {
    const g = D.routes.grid;
    if (!g) return;
    const me = this.bot.entity.position;
    let best = null, bd = Infinity;
    for (let dx = -30; dx <= 30; dx++) for (let dz = -30; dz <= 30; dz++) {
      const i = D.routes.idx(Math.floor(me.x) + dx, Math.floor(me.z) + dz);
      if (i < 0 || g.cost[i] <= 0 || g.cost[i] > 1.9) continue;
      const d = dx * dx + dz * dz;
      if (d < bd) { bd = d; best = { x: Math.floor(me.x) + dx + 0.5, y: g.y[i], z: Math.floor(me.z) + dz + 0.5 }; }
    }
    if (best && bd > 2) return this.walkRoute(best, { noPaths: true });
  },
  harvest(t) { this.busy = { label: `harvesting ${t.text || "crops"}` }; return this.harvestCrop(t.arg); },
  feed(t) { this.busy = { label: `feeding the ${t.text || "animals"}` }; return this.feedAnimals(t.arg); },
  collect(t) { this.busy = { label: `collecting ${t.text}` }; return this.collectProduce(t.text); },
  rename(t) { return this.renameThing(t.text); },
  labels(t) { this.busy = { label: "fixing the door labels" }; return D.labels.rebuild().then((r) => this.say(`Checked ${r.checked} door labels and rebuilt ${r.rebuilt}.`).then(() => `rebuilt ${r.rebuilt} labels`)); },
  give(t) { this.busy = { label: `bringing ${t.text} to ${t.player}` }; return this.giveFromStore(t); },
  come(t) { this.busy = { label: `coming to ${t.player}` }; this.offPathSince = Date.now(); return this.comeToPlayer(t.player); },
  tp(t) { this.busy = { label: `teleporting to ${t.player}` }; return this.teleportToPlayer(t.player); },
  goto(t) { this.busy = { label: `going to ${t.text}` }; return this.gotoPlace(t.text, null); },
  // teleport straight to a place or area (only when a player said teleport)
  async tpto(t) {
    const area = this.resolveArea(t.text);
    const hit = area ? { x: area.target.x, y: area.target.y, z: area.target.z, name: `${area.loc} ${area.areaKey}` } : (() => { const h = D.findPlace(t.text); return h ? { ...h[1], name: h[0] } : null; })();
    if (!hit) return this.say(`I don't know where ${t.text} is.`);
    await rcon(`tp ${this.name} ${hit.x + 0.5} ${hit.y} ${hit.z + 0.5}`);
    await this.settle();
    return `teleported to ${hit.name}`;
  },
  lead(t) { this.busy = { label: `taking ${t.player} to ${t.text}` }; return this.gotoPlace(t.text, t.player); },
  follow(t) { this.busy = { label: `following ${t.text || t.player}` }; this.offPathSince = Date.now(); return this.follow(t); },
  emote(t) { return this.emote(t.text || t.arg, t.player); },
  look(t) { this.busy = { label: "looking around" }; return this.lookAround(t.player, t.text); },
  improve(t) { this.busy = { label: `improving the area for ${t.player}` }; return this.improve(t.player, t.text); },
  animals(t) { this.busy = { label: "caring for the farm animals" }; return this.animalCare(); },
  tame(t) { this.busy = { label: "taming horses" }; return this.tameHorse().then((r) => r ?? this.say("I couldn't find any wild horses nearby.")); },
  garden(t) { this.busy = { label: "gardening" }; return this.gardenCare(); },
  kindness(t) { this.busy = { label: `doing something nice for ${t.friend}` }; return this.kindness(t.friend); },
  villagers(t) { this.busy = { label: "checking on the villagers" }; return this.villagerRounds(); },
  report(t) { this.busy = { label: "writing the mayor's report" }; return this.mayorReport(); },
  craft(t) { this.busy = { label: `crafting ${t.text}` }; return this.craft(t); },
  bake(t) { this.busy = { label: "baking bread" }; return this.bake(); },
  storehouse(t) { this.busy = { label: "sorting the storehouse" }; return this.gotoPlace("storehouse").then(() => D.inventory.refresh()).then((d) => `${Object.keys(d.items).length} kinds of items in stock`); },
  stock(t) { return D.inventory.refresh().then(() => this.say(D.inventory.summary(40))); },
  remap(t) { this.busy = { label: "surveying the roads" }; const back = this.bot.entity.position.clone(); return D.routes.remap(this).then(async (r) => { await rcon(`tp ${this.name} ${back.x} ${back.y} ${back.z}`); await this.settle(); return `mapped ${r.walk} walkable blocks`; }); },
  play(t) {
    if (/\b(cart|minecart|wagon|train)\b/i.test(`${t.text} ${t.message}`)) {
      const npcsOnly = /\b(you guys|between (you|yourselves|them)|each other|without me|ai vs|vs ai|versus|against each other|yourselves|so i (can )?(see|watch)|watch you)\b/i.test(t.message ?? "");
      this.busy = { label: "playing minecart chase" };
      return D.carts.chase(this, npcsOnly ? null : t.player, npcsOnly);
    }
    const kind = /tag/.test(t.text || t.message) ? "tag" : "soccer";
    const npcsOnly = /\b(you guys|between (you|yourselves|them)|each other|without me|ai vs|vs ai|versus|against each other|yourselves|so i (can )?(see|watch)|watch you)\b/i.test(t.message ?? "");
    this.busy = { label: `playing ${kind}` };
    return kind === "tag" ? D.games.tag(this, npcsOnly ? null : t.player) : D.games.soccer(this, npcsOnly ? null : t.player, npcsOnly);
  },
  agenda(t) {
    const slot = t.slot;
    this.busy = { label: slot.label };
    const act = slot.do;
    if (act === "bake") return this.bake();
    if (act === "garden") return D.team.due(`garden`, D.behaviors.schedules.gardenMinutes) ? (D.team.mark("garden"), this.gardenCare()) : this.wander();
    if (act === "animals") return D.team.due(`animals`, D.behaviors.schedules.animalCareMinutes) ? (D.team.mark("animals"), this.animalCare()) : this.wander();
    if (act === "farm") return this.farm(true);
    if (act === "storehouse") return EXTRA.storehouse.call(this, t);
    if (act === "rounds") return this.wander();
    if (act === "craft") return this.craftChore();
    if (act === "home") return this.goHome();
    if (act === "visit") { const f = D.friendOf(this.name); return f ? this.kindness(f) : this.wander(); }
    return this.wander();
  },
};

// Small useful crafting for the storehouse during the day (only from real materials).
methods.craftChore = async function () {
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
};

module.exports = { init, deps, methods, EXTRA };
