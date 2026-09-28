// The nation dashboard: turns the town's records into a few numbers and goals so the mayor's reviews, the
// Gazette and every NPC's prompt push the same direction ("advance the city as a nation"). Goals live in
// config/behaviors.json under "nation" and are measured live from villagers, beds, places, skills, lessons
// and the work log; nothing here is stored except what's already in those files.
const { log } = require("./core");

class Nation {
  constructor(D) { this.D = D; }
  cfg() { return this.D.behaviors?.nation ?? { name: "Wolf Ridge", goals: [] }; }
  metrics() {
    const D = this.D, day = Date.now() - 24 * 3600000;
    const entries = D.team?.work?.entries ?? [];
    const villagers = D.villagers?.list?.() ?? [];
    const bedsReg = D.beds?.all ? D.beds.all() : Object.values(D.beds?.data?.beds ?? {});
    const places = D.allPlaces ? Object.values(D.allPlaces()) : [];
    let skills = 0; try { skills = D.skills?.().list?.().length ?? 0; } catch {}
    const m = {
      villagers: villagers.length,
      working: villagers.filter((v) => v.profession && v.profession !== "none" && v.profession !== "nitwit").length,
      beds: bedsReg.length,
      places: places.length,
      landmarks: places.filter((p) => !p.source || p.source !== "sign").length,
      skills,
      workDay: entries.filter((w) => w.started > day && w.status === "done").length,
      failDay: entries.filter((w) => w.started > day && /^(failed|blocked|stopped)$/.test(w.status)).length,
      todoOpen: (D.todo?.data?.items ?? []).filter((i) => i.status === "open").length,
      lessons: D.lessons?.data?.lessons?.length ?? 0,
      humansOnline: D.team?.humans?.().length ?? 0,
    };
    return m;
  }
  goals() {
    const m = this.metrics();
    return (this.cfg().goals ?? []).map((g) => {
      const value = m[g.metric] ?? 0, pct = g.target ? Math.min(100, Math.round(100 * value / g.target)) : 0;
      return { ...g, value, pct, done: value >= (g.target ?? Infinity) };
    });
  }
  // one short block of text for prompts and chat
  dashboard(short = false) {
    const c = this.cfg(), m = this.metrics(), gs = this.goals();
    const head = `${c.name ?? "Wolf Ridge"}${c.motto ? ` - "${c.motto}"` : ""}: ${m.villagers} citizens (${m.working} with jobs), ${m.beds} beds, ${m.places} places, ${m.skills} skills, ${m.workDay} jobs done in the last day (${m.failDay} failed), ${m.todoOpen} open to-dos, ${m.lessons} lessons learned.`;
    if (short) return head;
    const lines = gs.map((g) => `${g.done ? "[done]" : `[${g.pct}%]`} ${g.label}: ${g.value}/${g.target}${g.why ? ` - ${g.why}` : ""}`);
    return `${head}\nNational goals:\n${lines.join("\n") || "(none set)"}`;
  }
  nextGoal() { return this.goals().filter((g) => !g.done).sort((a, b) => a.pct - b.pct)[0] ?? null; }
}

module.exports = { Nation };
