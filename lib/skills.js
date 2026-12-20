// Shared skill library: one markdown file per skill in skills/, plus skills/index.json. Every NPC reads and writes the
// same library, so what one learns (or improves) all of them know. Writes go through a per-file lock and re-read the
// index from disk first, so NPCs (and a human or agent editing the files) don't overwrite each other.
const fs = require("fs");
const path = require("path");
const { log, readJSON, writeJSON, withLock, chatLLM, webSearch, webFetch } = require("./core");

const DIR = path.join(__dirname, "..", "skills");
const INDEX = path.join(DIR, "index.json");
const BOSS_COOLDOWN_MS = 4 * 3600000; // Boss can write at most 1 skill every 4 hours autonomously
const DAY_MS = 86400000;
const MAX_ACTIVE_PROMPT_SKILLS = 25;   // Keep active prompt footprint bounded so executors don't get overwhelmed
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

class Skills {
  constructor(builtins = {}, legacy = {}, dirPath = null) {
    this.dir = dirPath || DIR;
    this.indexPath = path.join(this.dir, "index.json");
    this.isMock = this.dir.includes("mock");

    if (!this.isMock) {
      fs.mkdirSync(this.dir, { recursive: true });
      const idx = readJSON(this.indexPath, null);
      if (!idx) {
        const skills = {};
        for (const [name, note] of Object.entries(builtins)) skills[slug(name)] = this.entry(name, note, "builtin", []);
        for (const [name, v] of Object.entries(legacy)) skills[slug(name)] = this.entry(name, v.note, v.by ?? "unknown", []);
        writeJSON(this.indexPath, { skills, lastBossWriteAt: null });
        for (const s of Object.values(skills)) this.writeFile(s, s.note, []);
      }
    } else {
      this.mockData = { skills: {}, lastBossWriteAt: null };
      for (const [name, note] of Object.entries(builtins)) {
        this.mockData.skills[slug(name)] = this.entry(name, note, "builtin", []);
      }
    }
  }

  entry(name, note, by, sources) {
    const now = new Date().toISOString();
    return {
      name,
      slug: slug(name),
      file: `${slug(name)}.md`,
      note,
      summary: note.slice(0, 160),
      version: 1,
      learnedBy: by,
      updatedBy: by,
      created: now,
      updated: now,
      sources,
      uses: 0,
    };
  }

  index() {
    if (this.isMock) return this.mockData;
    return readJSON(this.indexPath, { skills: {}, lastBossWriteAt: null });
  }

  saveIndex(idx) {
    if (this.isMock) {
      this.mockData = idx;
      return;
    }
    writeJSON(this.indexPath, idx);
  }

  list() {
    return Object.values(this.index().skills);
  }

  get(name) {
    const i = this.index().skills;
    return i[slug(name)] ?? Object.values(i).find((s) => s.name.toLowerCase() === String(name).toLowerCase()) ?? null;
  }

  // Check if the boss is allowed to write a new autonomous skill (max 1 per 4 hours)
  canBossWriteSkill() {
    const last = this.index().lastBossWriteAt;
    if (!last) return true;
    return (Date.now() - Date.parse(last)) >= BOSS_COOLDOWN_MS;
  }

  recordBossWrite() {
    const idx = this.index();
    idx.lastBossWriteAt = new Date().toISOString();
    this.saveIndex(idx);
  }

  writeFile(s, note, history) {
    if (this.isMock) return;
    const md = [
      `# ${s.name}`, "",
      `version ${s.version} - learned by ${s.learnedBy}, last updated by ${s.updatedBy} on ${s.updated.slice(0, 10)}`, "",
      "## Skill", "", note, "",
      "## Sources", "", ...(s.sources?.length ? s.sources.map((u) => `- ${u}`) : ["- (none)"]),
      ...(history.length ? ["", "## Earlier versions", "", ...history.map((h) => `### v${h.version} by ${h.by}\n\n${h.note}\n`)] : []),
    ].join("\n");
    const tmp = path.join(this.dir, `${s.file}.tmp`);
    fs.writeFileSync(tmp, md);
    fs.renameSync(tmp, path.join(this.dir, s.file));
  }

  async upsert({ name, note, sources = [], by, isBoss = false }) {
    if (this.isMock) {
      const idx = this.index();
      const key = slug(name);
      const old = idx.skills[key];
      let s;
      if (old) {
        s = { ...old, note, summary: note.slice(0, 160), version: old.version + 1, updatedBy: by, updated: new Date().toISOString(), sources };
      } else {
        s = this.entry(name, note, by, sources);
      }
      idx.skills[key] = s;
      if (isBoss) idx.lastBossWriteAt = new Date().toISOString();
      return s;
    }

    return withLock(this.indexPath, async () => {
      const idx = this.index();
      const key = slug(name);
      const old = idx.skills[key];
      let s, history = [];
      if (old) {
        history = [...(old.history ?? []), { version: old.version, by: old.updatedBy, note: old.note }].slice(-3);
        s = { ...old, note, summary: note.slice(0, 160), version: old.version + 1, updatedBy: by, updated: new Date().toISOString(), sources: [...new Set([...(old.sources ?? []), ...sources])].slice(-12), history };
      } else {
        s = this.entry(name, note, by, sources);
      }
      idx.skills[key] = s;
      if (isBoss) idx.lastBossWriteAt = new Date().toISOString();
      this.saveIndex(idx);
      this.writeFile(s, note, history);
      log("skills", `${by} ${old ? `improved ${name} to v${s.version}` : `learned ${name}`}`);
      return s;
    });
  }

  async used(name) {
    if (this.isMock) {
      const s = this.get(name);
      if (s) s.uses = (s.uses ?? 0) + 1;
      return;
    }
    return withLock(this.indexPath, async () => {
      const idx = this.index();
      const s = idx.skills[slug(name)];
      if (s) {
        s.uses = (s.uses ?? 0) + 1;
        this.saveIndex(idx);
      }
    });
  }

  // Curated, optimized summary for executors: only returns top MAX_ACTIVE_PROMPT_SKILLS to prevent prompt bloat
  summary(limit = MAX_ACTIVE_PROMPT_SKILLS) {
    return this.list()
      // each use counts like being updated 2 days more recently (uses * 2 alone was lost next to millisecond timestamps)
      .sort((a, b) => (b.uses * 2 * DAY_MS + Date.parse(b.updated)) - (a.uses * 2 * DAY_MS + Date.parse(a.updated)))
      .slice(0, limit)
      .map((s) => `${s.name} (v${s.version}): ${s.summary}`)
      .join(" | ");
  }

  relevant(text, limit = 3) {
    const words = new Set(String(text).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3));
    return this.list()
      .filter((s) => s.name.toLowerCase().split(/\s+/).some((w) => words.has(w)))
      .slice(0, limit)
      .map((s) => `${s.name}: ${s.note}`)
      .join("\n");
  }

  // Research on the web (SearXNG + page text) and write a new or improved note.
  // When performed autonomously by the boss, enforces the 4-hour cooldown.
  async research(topic, npc, { improve = false, isBoss = false, force = false } = {}) {
    if (isBoss && !force && !this.canBossWriteSkill()) {
      const remainingHours = Math.round((BOSS_COOLDOWN_MS - (Date.now() - Date.parse(this.index().lastBossWriteAt))) / 360000) / 10;
      log("skills", `boss skill write skipped (cooldown active, ${remainingHours}h remaining)`);
      return null;
    }

    const existing = this.get(topic);
    let found = "", sources = [];
    try {
      const r = await webSearch(`${topic} minecraft how to`, 5);
      sources = r.results.slice(0, 3).map((x) => x.url);
      const pages = [];
      for (const x of r.results.slice(0, 3)) pages.push(`--- ${x.title} (${x.url})\n${await webFetch(x.url, 2500)}`);
      found = `${r.results.map((x) => `- ${x.title}: ${x.snippet}`).join("\n")}\n\n${pages.join("\n\n")}`;
    } catch (e) {
      found = `(search failed: ${e.message})`;
    }

    const note = (await chatLLM(npc.cfg.llm,
      "You maintain a shared skill library for Minecraft builder NPCs. Write a compact, practical skill note (plain text, max 900 characters): key facts, proportions, a vanilla block palette with exact minecraft: ids, and a short step-by-step approach. " +
      (improve && existing ? "Improve the existing note with the new research: keep what is correct, fix mistakes, add what is missing." : ""),
      `Topic: ${topic}\n${existing ? `Existing note (v${existing.version}):\n${existing.note}\n\n` : ""}Research:\n${found.slice(0, 8000)}`, { maxTokens: 1200, timeoutMs: 180000 }))
      .replace(/\s+/g, " ").trim().slice(0, 1000);

    if (!note) throw new Error("no note written");
    return this.upsert({ name: existing?.name ?? topic, note, sources, by: npc.name, isBoss });
  }
}

module.exports = { Skills, SKILLS_DIR: DIR, BOSS_COOLDOWN_MS, MAX_ACTIVE_PROMPT_SKILLS };
