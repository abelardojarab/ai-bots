// Reflection subsystem: synthesizes low-level work logs, chat, and town events into high-level town memories.
// Based on the Generative Agents reflection architecture -- prevents prompt bloat by keeping concise, high-signal memories.
const path = require("path");
const { readJSON, writeJSON, log, chatLLM } = require("./core");

const FILE = path.join(__dirname, "..", "reflections.json");
const MAX_REFLECTIONS = 30;

class Reflections {
  constructor(filePath = null) {
    this.filePath = filePath || FILE;
    this.data = this.filePath.startsWith("mock")
      ? { nextId: 1, reflections: [] }
      : readJSON(this.filePath, { nextId: 1, reflections: [] });
  }

  save() {
    if (this.filePath.startsWith("mock")) return;
    this.data.reflections = this.data.reflections.slice(-MAX_REFLECTIONS);
    writeJSON(this.filePath, this.data);
  }

  all() {
    return this.data.reflections;
  }

  latest(n = 6) {
    return this.data.reflections.slice(-n);
  }

  add(text, type = "insight", source = "system") {
    const cleanText = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    if (!cleanText) return null;
    const item = {
      id: this.data.nextId++,
      at: new Date().toISOString(),
      type,
      source,
      text: cleanText,
    };
    this.data.reflections.push(item);
    this.save();
    return item;
  }

  summary(limit = 6) {
    const items = this.latest(limit);
    if (!items.length) return "No reflections recorded yet.";
    return items.map((r) => `- ${r.text}`).join("\n");
  }

  // Synthesizes recent logs into 3-5 high-level reflections using the boss LLM
  async reflect(npc, facts = {}) {
    if (!npc || !npc.cfg?.llm) return [];
    const system =
      "You are the reflection memory engine of an AI Minecraft town. " +
      "Synthesize the recent low-level events, chores, and conversations into 3 to 5 concise, high-level town memories or insights. " +
      "Focus on lasting facts, player preferences, resource bottlenecks, or completed projects. " +
      "Output ONLY 3-5 bullet lines starting with '- ', max 120 characters per line. No markdown formatting or preamble.";

    const userPrompt = `Recent town activity:\n` +
      `Work: ${facts.work || "normal routines"}\n` +
      `Chat: ${facts.chat || "peaceful quiet"}\n` +
      `Stock: ${facts.stock || "balanced"}\n` +
      `To-Do: ${facts.todo || "up to date"}`;

    let response = "";
    try {
      response = await chatLLM(npc.cfg.llm, system, userPrompt, { maxTokens: 400, timeoutMs: 60000 });
    } catch (e) {
      log("reflections", "LLM reflection failed:", e.message);
      return [];
    }

    const lines = response
      .split("\n")
      .map((l) => l.replace(/^[-*•\d.]+\s*/, "").trim())
      .filter((l) => l.length >= 10 && l.length <= 150)
      .slice(0, 5);

    const added = [];
    for (const line of lines) {
      const item = this.add(line, "reflection", npc.name);
      if (item) added.push(item);
    }
    log("reflections", `generated ${added.length} reflections from town activity`);
    return added;
  }
}

module.exports = { Reflections, MAX_REFLECTIONS };
