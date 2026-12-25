// Learning from failure (a cheap, model-agnostic stand-in for reinforcement learning):
//  - every failed, blocked or stopped task and every stuck-rescue becomes a short lesson
//    ("what went wrong -> what to do next time"), written by the NPC's own LLM
//  - lessons are shared by all NPCs, kept per task type, deduplicated (a repeat raises its count),
//    and the relevant ones are put into an NPC's prompt before it decides what to do
//  - success/failure counts per task type give the team a track record
//  - lessons seen 3+ times are distilled into the shared skill library as a versioned skill note,
//    so they survive as team knowledge (skills/lessons-<type>.md)
//  - walking is done by the pathfinder, not by the model, so a written "lesson" can't change it: failed walks are
//    counted per spot instead (hotspots), which tells a person or a builder exactly which doorway/stair to fix
const path = require("path");
const { readJSON, writeJSON, log, chatLLM, withLock } = require("./core");

const FILE = path.join(__dirname, "..", "lessons.json");
const MAX_LESSONS = 120;
const DISTILL_AT = 3;
// what every model that writes rules is told
const RULE_LIMITS = "A rule never has blocks placed, broken or moved outside "
  + "an approved build: no temporary blocks or stairs, and streets and "
  + "doorways stay clear. ";
const MAX_RULES = 12;
// software-level advice the game NPCs cannot act on (they came from crash messages: "check if the object exists first")
const SOFTWARE = /\b(null|undefined|optional chaining|exception|backoff|retry with|property|properties|crash|stack trace|variable|function|object exists|timeout|aborted)\b/i;
const STOP = new Set("the a an and or to of in on at for with from by is was were be it its this that i we you my our your not no so up out into as do did done".split(" "));
const words = (s) => new Set(String(s ?? "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)));
const overlap = (a, b) => { const A = words(a), B = words(b); if (!A.size || !B.size) return 0; let n = 0; for (const w of A) if (B.has(w)) n++; return n / Math.min(A.size, B.size); };

class Lessons {
  constructor(D = null, filePath = null) {
    this.D = D;
    this.filePath = filePath || FILE;
    this.isMock = this.filePath.startsWith("mock");
    this.data = this.isMock ? { lessons: [], stats: {}, nextId: 1 } : readJSON(this.filePath, { lessons: [], stats: {}, nextId: 1 });
    this.data.lessons ??= []; this.data.stats ??= {}; this.data.nextId ??= 1; this.data.hotspots ??= {};
  }
  save() {
    this.data.lessons = this.data.lessons.sort((a, b) => (b.count - a.count) || (b.at > a.at ? 1 : -1)).slice(0, MAX_LESSONS);
    if (!this.isMock) writeJSON(this.filePath, this.data);
  }
  // track record per task type
  outcome(type, ok) {
    if (!type) return;
    const s = (this.data.stats[type] ??= { done: 0, failed: 0 });
    ok ? s.done++ : s.failed++;
    s.last = new Date().toISOString();
    this.save();
  }
  statsText(limit = 8) {
    return Object.entries(this.data.stats).filter(([, s]) => s.failed > 0).sort((a, b) => b[1].failed - a[1].failed).slice(0, limit)
      .map(([t, s]) => `${t}: ${s.done} ok / ${s.failed} failed`).join(", ");
  }
  // add (or reinforce) a lesson without an LLM
  add({ type, text, by = "team", reason = "" }) {
    const clean = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 240);
    if (!clean) return null;
    const same = this.data.lessons.find((l) => l.type === type && overlap(l.text, clean) >= 0.5);
    if (same) { same.count++; same.at = new Date().toISOString(); same.text = clean.length > same.text.length ? clean : same.text; same.reason = reason || same.reason; this.save(); return same; }
    const l = { id: this.data.nextId++, type: type || "general", text: clean, reason: String(reason ?? "").slice(0, 160), by, count: 1, at: new Date().toISOString(), distilled: false };
    this.data.lessons.push(l);
    this.save();
    return l;
  }
  // Adds a rule of the mayor's (its text) for all NPCs, or renews the one
  // that says the same. The newest are kept. Returns the rule, or null when
  // it is empty or about software.
  addRule({ text, by }) {
    const clean = (typeof text === "string" ? text : "")
      .replace(/\s+/g, " ").trim().slice(0, 240);
    if (!clean || SOFTWARE.test(clean)) return null;
    const rule = { text: clean, by, at: new Date().toISOString() };
    this.data.rules = [...(this.data.rules ?? []).filter((old) =>
      overlap(old.text, clean) < 0.5), rule].slice(-MAX_RULES);
    this.save();
    log("lessons", `new rule by ${by}: ${clean}`);
    return rule;
  }

  // Returns the mayor's rules, one a line, "" without any.
  rulesText() {
    return (this.data.rules ?? []).map(({ text }) => `- ${text}`).join("\n");
  }

  // a failure happened: have an LLM turn it into a one-line lesson, then store it
  async learn({ npc, type, label = "", reason = "", llm = null }) {
    const t = type || "general";
    this.outcome(t, false);
    this.D?.mayorHelp?.failed({ npc, type: t, label, reason })
      .catch((error) => log("lessons", "mayor's help failed:", error.message));
    if (t === "walk") return this.hotspot({ label, reason, by: npc?.name ?? "team" });
    const model = llm ?? (npc?.cfg?.paid ? this.D?.team?.online?.().find((m) => !m.cfg.paid && m.cfg.llm)?.cfg.llm : npc?.cfg?.llm) ?? npc?.cfg?.llm;
    const by = npc?.name ?? "team";
    let text = "";
    if (model && !this.isMock) {
      try {
        text = await chatLLM(model,
          "You turn one failed Minecraft NPC task into one practical lesson for the whole NPC team. The lesson must be about the game world: a place, block, item, route, time of day, mob or villager, and what to do there instead. Never give programming advice (null checks, retries, timeouts, code). If the failure was a software error with nothing to learn in the game, answer NONE. Otherwise answer with ONE sentence of at most 30 words in the form 'When <situation>, <do this instead>'. No preamble.",
          `Task type: ${t}\nTask: ${label || "(no label)"}\nWhat went wrong: ${reason || "unknown"}\nWhere: ${npc?.bot?.entity ? npc.bot.entity.position.floored().toString() : "unknown"}\nTeam track record for this type: ${JSON.stringify(this.data.stats[t] ?? {})}`,
          { maxTokens: 80 });
      } catch (e) { log("lessons", `lesson writing failed: ${e.message}`); }
    }
    text = String(text ?? "").split("\n").map((s) => s.trim()).filter(Boolean)[0] ?? "";
    // a lesson nobody can act on in the game is noise in every later prompt: keep only the failure count for those
    if (!/^when\b/i.test(text) || SOFTWARE.test(text)) { log("lessons", `${by}: no lesson from the failed ${t} task (${String(reason || label).slice(0, 80)})`); return null; }
    const l = this.add({ type: t, text, by, reason: reason || label });
    log("lessons", `${by} learned (${t}, x${l.count}): ${l.text}`);
    return l;
  }
  // a spot NPCs keep failing to walk to (rounded to 4 blocks, so one doorway = one hotspot)
  hotspot({ label = "", reason = "", by = "team" }) {
    const m = `${label} ${reason}`.match(/(-?\d+) (-?\d+) (-?\d+)/);
    const k = m ? `${Math.floor(+m[1] / 4) * 4},${m[2]},${Math.floor(+m[3] / 4) * 4}` : String(label).slice(0, 40) || "unknown";
    const h = (this.data.hotspots[k] ??= { at: m ? `${m[1]} ${m[2]} ${m[3]}` : "", label: String(label).slice(0, 80), count: 0, by: [] });
    h.count++; h.last = new Date().toISOString(); h.reason = String(reason).slice(0, 120);
    if (!h.by.includes(by)) h.by.push(by);
    this.save();
    log("lessons", `${by} couldn't walk to ${h.at || h.label} (${h.count}x there)`);
    return { type: "walk", text: `hard to reach: ${h.at || h.label}`, count: h.count };
  }
  hotspotsText(limit = 5) {
    return Object.values(this.data.hotspots).sort((a, b) => b.count - a.count).slice(0, limit)
      .map((h) => `${h.at || h.label} (${h.count}x${h.label ? `, ${h.label.replace(/^reach /, "")}` : ""})`).join("; ");
  }
  // lessons that matter for this text / task type, best first
  relevant(text, limit = 3) {
    const q = String(text ?? "");
    const type = q.trim().split(/\s+/)[0]?.toLowerCase();
    return this.data.lessons
      .map((l) => ({ l, score: (l.type === type ? 2 : 0) + overlap(`${l.type} ${l.text} ${l.reason}`, q) + Math.min(l.count, 5) * 0.2 }))
      .filter((x) => x.score >= 0.6)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => `[${x.l.type} x${x.l.count}] ${x.l.text}`);
  }
  summary(limit = 6) {
    const hs = this.hotspotsText(3);
    return [...this.data.lessons.slice(0, limit).map((l) => `[${l.type} x${l.count}] ${l.text}`), ...(hs ? [`[walk] hardest places to reach: ${hs}`] : [])].join("\n");
  }
  // lessons repeated DISTILL_AT+ times become a skill note everyone can read and improve
  async distill(skills = this.D?.skills) {
    if (typeof skills === "function") skills = skills();   // the town context registers the library as a factory
    if (!skills?.upsert) return 0;
    const byType = {};
    for (const l of this.data.lessons) if (l.count >= DISTILL_AT && !l.distilled) (byType[l.type] ??= []).push(l);
    let n = 0;
    for (const [type, ls] of Object.entries(byType)) {
      const existing = skills.get?.(`lessons ${type}`)?.note ?? "";
      const note = `${existing ? existing + "\n" : ""}${ls.map((l) => `- ${l.text} (seen ${l.count}x)`).join("\n")}`.slice(0, 3000);
      await skills.upsert({ name: `lessons ${type}`, note, sources: [], by: "team (learned from failures)" });
      for (const l of ls) l.distilled = true;
      n += ls.length;
    }
    if (n) { this.save(); log("lessons", `distilled ${n} repeated lesson(s) into the skill library`); }
    return n;
  }
}

module.exports = { Lessons, MAX_LESSONS, DISTILL_AT, RULE_LIMITS };
