// Shared town conversation log: every NPC reads the same recent chat as context.
// Bounded on purpose: the file keeps the last KEEP lines, and prompts only get the newest lines that fit a character budget.
const path = require("path");
const { readJSON, writeJSON } = require("./core");

const FILE = path.join(__dirname, "..", "chatlog.json");
const KEEP = 300;            // lines kept on disk
const MAX_AGE_H = 12;        // lines older than this never go into a prompt
const hhmm = (t) => new Date(t).toISOString().slice(11, 16);

class ChatLog {
  constructor() {
    this.data = readJSON(FILE, { lines: [] });
    this.dirty = false;
    setInterval(() => this.flush(), 15000);
  }
  add(who, text, kind = "player") {
    const t = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, kind === "npc" ? 220 : 300);
    if (!t) return;
    // every NPC hears the same chat line, keep it once
    if (this.data.lines.slice(-8).some((l) => l.who === who && l.text === t && Date.now() - l.at < 6000)) return;
    this.data.lines.push({ at: Date.now(), who, kind, text: t });
    if (this.data.lines.length > KEEP) this.data.lines = this.data.lines.slice(-KEEP);
    this.dirty = true;
  }
  flush() {
    if (!this.dirty) return;
    this.dirty = false;
    try { writeJSON(FILE, this.data); } catch {}
  }
  // newest lines that fit the budget, returned oldest first
  recent(maxLines = 30, maxChars = 2400) {
    const since = Date.now() - MAX_AGE_H * 3600000;
    const out = [];
    let used = 0;
    for (let i = this.data.lines.length - 1; i >= 0 && out.length < maxLines; i--) {
      const l = this.data.lines[i];
      if (l.at < since) break;
      const s = `${hhmm(l.at)} ${l.who}: ${l.text}`;
      if (used + s.length > maxChars) break;
      used += s.length;
      out.push(s);
    }
    return out.reverse();
  }
}

module.exports = { ChatLog };
