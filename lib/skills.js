// Shared skill library: one markdown file per skill in skills/, plus skills/index.json. Every NPC reads and writes the
// same library, so what one learns (or improves) all of them know. Writes go through a per-file lock and re-read the
// index from disk first, so NPCs (and a human or agent editing the files) don't overwrite each other.
const fs = require("fs");
const path = require("path");
const { log, readJSON, writeJSON, withLock, chatLLM, webSearch, webFetch } = require("./core");

const DIR = path.join(__dirname, "..", "skills");
const INDEX = path.join(DIR, "index.json");
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

class Skills {
  constructor(builtins = {}, legacy = {}) {
    fs.mkdirSync(DIR, { recursive: true });
    const idx = readJSON(INDEX, null);
    if (!idx) {
      // first run: move the built-in notes and the old state.json skills into the library
      const skills = {};
      for (const [name, note] of Object.entries(builtins)) skills[slug(name)] = this.entry(name, note, "builtin", []);
      for (const [name, v] of Object.entries(legacy)) skills[slug(name)] = this.entry(name, v.note, v.by ?? "unknown", []);
      writeJSON(INDEX, { skills });
      for (const s of Object.values(skills)) this.writeFile(s, s.note, []);
    }
  }
  entry(name, note, by, sources) {
    const now = new Date().toISOString();
    return { name, slug: slug(name), file: `${slug(name)}.md`, note, summary: note.slice(0, 160), version: 1, learnedBy: by, updatedBy: by, created: now, updated: now, sources, uses: 0 };
  }
  index() { return readJSON(INDEX, { skills: {} }); }
  list() { return Object.values(this.index().skills); }
  get(name) { const i = this.index().skills; return i[slug(name)] ?? Object.values(i).find((s) => s.name.toLowerCase() === String(name).toLowerCase()) ?? null; }
  writeFile(s, note, history) {
    const md = [`# ${s.name}`, "", `version ${s.version} - learned by ${s.learnedBy}, last updated by ${s.updatedBy} on ${s.updated.slice(0, 10)}`, "",
      "## Skill", "", note, "", "## Sources", "", ...(s.sources?.length ? s.sources.map((u) => `- ${u}`) : ["- (none)"]),
      ...(history.length ? ["", "## Earlier versions", "", ...history.map((h) => `### v${h.version} by ${h.by}\n\n${h.note}\n`)] : [])].join("\n");
    const tmp = path.join(DIR, `${s.file}.tmp`);
    fs.writeFileSync(tmp, md);
    fs.renameSync(tmp, path.join(DIR, s.file));
  }
  // add a new skill or a new version of an existing one (keeps the last 3 versions in the file)
  async upsert({ name, note, sources = [], by }) {
    return withLock(INDEX, async () => {
      const idx = this.index();
      const key = slug(name);
      const old = idx.skills[key];
      let s, history = [];
      if (old) {
        history = [...(old.history ?? []), { version: old.version, by: old.updatedBy, note: old.note }].slice(-3);
        s = { ...old, note, summary: note.slice(0, 160), version: old.version + 1, updatedBy: by, updated: new Date().toISOString(), sources: [...new Set([...(old.sources ?? []), ...sources])].slice(-12), history };
      } else s = this.entry(name, note, by, sources);
      idx.skills[key] = s;
      writeJSON(INDEX, idx);
      this.writeFile(s, note, history);
      log("skills", `${by} ${old ? `improved ${name} to v${s.version}` : `learned ${name}`}`);
      return s;
    });
  }
  async used(name) {
    return withLock(INDEX, async () => { const idx = this.index(); const s = idx.skills[slug(name)]; if (s) { s.uses = (s.uses ?? 0) + 1; writeJSON(INDEX, idx); } });
  }
  summary(limit = 25) {
    return this.list().sort((a, b) => (b.uses ?? 0) - (a.uses ?? 0)).slice(0, limit).map((s) => `${s.name} (v${s.version}): ${s.summary}`).join(" | ");
  }
  relevant(text, limit = 3) {
    const words = new Set(String(text).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3));
    return this.list().filter((s) => s.name.toLowerCase().split(/\s+/).some((w) => words.has(w))).slice(0, limit).map((s) => `${s.name}: ${s.note}`).join("\n");
  }
  // research on the web (SearXNG + page text) and write a new or improved note
  async research(topic, npc, { improve = false } = {}) {
    const existing = this.get(topic);
    let found = "", sources = [];
    try {
      const r = await webSearch(`${topic} minecraft how to`, 5);
      sources = r.results.slice(0, 3).map((x) => x.url);
      const pages = [];
      for (const x of r.results.slice(0, 3)) pages.push(`--- ${x.title} (${x.url})\n${await webFetch(x.url, 2500)}`);
      found = `${r.results.map((x) => `- ${x.title}: ${x.snippet}`).join("\n")}\n\n${pages.join("\n\n")}`;
    } catch (e) { found = `(search failed: ${e.message})`; }
    const note = (await chatLLM(npc.cfg.llm,
      "You maintain a shared skill library for Minecraft builder NPCs. Write a compact, practical skill note (plain text, max 900 characters): key facts, proportions, a vanilla block palette with exact minecraft: ids, and a short step-by-step approach. " +
      (improve && existing ? "Improve the existing note with the new research: keep what is correct, fix mistakes, add what is missing." : ""),
      `Topic: ${topic}\n${existing ? `Existing note (v${existing.version}):\n${existing.note}\n\n` : ""}Research:\n${found.slice(0, 8000)}`, { maxTokens: 1200, timeoutMs: 180000 }))
      .replace(/\s+/g, " ").trim().slice(0, 1000);
    if (!note) throw new Error("no note written");
    return this.upsert({ name: existing?.name ?? topic, note, sources, by: npc.name });
  }
}

module.exports = { Skills, SKILLS_DIR: DIR };
