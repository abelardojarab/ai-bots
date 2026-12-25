// How the mayor shares out jobs by the clock: its adviser's model, which is
// free, drafts who does what. The mayor's own model is paid, and sees the
// jobs in its review.
const { log, chatLLM } = require("../core");
const { getContext } = require("../context");

const delegateMethods = {
  // Asks the adviser's model which of the helpers does which of the jobs
  // (texts). Returns { assign: { number of the job: name }, say }, or {}
  // without an enabled, free adviser or a usable answer.
  async planHelpers(situation, jobs, helpers) {
    const { team, behaviors } = getContext(this);
    const { advice } = behaviors;
    const adviser = advice?.enabled !== false && team.get(advice?.from);
    if (!adviser || adviser.cfg.paid) return {};
    const who = helpers.map((npc) => {
      const { x, z } = npc.bot.entity.position;
      return `${npc.name} at ${Math.round(x)} ${Math.round(z)}`
        + (npc.busy ? `, ${npc.busy.label}` : ", free");
    });
    try {
      const raw = await chatLLM({ ...adviser.cfg.llm,
        model: advice.model ?? adviser.cfg.llm.model },
      `You are ${adviser.name}, the adviser of ${this.name}, the mayor. `
        + `${situation} Choose one helper for each job: near ones and free `
        + "ones first, the work shared out. Output ONLY JSON: {\"assign\": "
        + "{\"1\": \"<helper>\"}, \"say\": \"<one friendly sentence of the "
        + "mayor to the town about it>\"}",
      `Jobs:\n${jobs.map((job, index) => `${index + 1}. ${job}`).join("\n")}`
        + `\nHelpers:\n${who.join("\n")}`,
      { maxTokens: 500, timeoutMs: 60000 });
      return JSON.parse(raw.replace(/^[^{]*/, "").replace(/[^}]*$/, ""));
    } catch (error) {
      log(this.name, "the adviser's plan failed:", error.message);
      return {};
    }
  },
};

module.exports = { delegateMethods };
