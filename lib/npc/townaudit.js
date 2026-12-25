// The mayor's audit of the villagers and golems (lib/townaudit.js): the
// mayor plans who of the NPCs helps whom, and they go there.
const { log, chatLLM } = require("../core");
const { getContext } = require("../context");

const MOST = 6;             // helped after one audit; the next finds the rest
const WALK = 150;           // blocks an NPC walks to somebody at most
const OFTEN = 3;            // freed so often a day, the cause is elsewhere
const flat = (one, two) => Math.hypot(one.x - two.x, one.z - two.z);

const townAuditMethods = {
  // Looks for villagers and golems in trouble and sends the NPCs to them,
  // as the mayor's model plans it, or else the nearest NPC. Returns the
  // report, which the mayor's review reads too.
  async auditTown() {
    const { team, townAudit } = getContext(this);
    this.busy = { label: "auditing the villagers and golems" };
    const all = await townAudit.findings();
    const found = all.slice(0, MOST);
    const helpers = team.online().filter((npc) => !npc.cfg.paid);
    const plan = found.length && helpers.length
      ? await this.planHelp(found, helpers) : {};
    const sent = [];
    for (const [index, finding] of found.entries()) {
      const nearest = [...helpers].sort((one, two) =>
        flat(one.bot.entity.position, finding.at)
        - flat(two.bot.entity.position, finding.at))[0];
      const npc = helpers.find(({ name }) =>
        name === plan.assign?.[index + 1]) ?? nearest;
      if (!npc) break;
      npc.enqueue({ type: "free", finding, duty: true });
      sent.push(`${npc.name} helps ${finding.name}, who ${finding.why}`);
    }
    const often = townAudit.often(OFTEN);
    townAudit.report = (all.length ? `${all.length} in trouble: `
      + `${sent.join("; ") || "nobody is free to help"}`
      : "every villager and golem in the city is fine")
      + (often.length ? `. Again and again: ${often.join(", ")}` : "");
    log(this.name, "town audit:", townAudit.report);
    team.addWork({ by: this.name, type: "audit", status: "done",
      label: `town audit: ${townAudit.report}` });
    if (plan.say) await this.say(String(plan.say).slice(0, 200));
    return townAudit.report;
  },

  // Asks the mayor's model who helps whom. Returns { assign: { number:
  // name }, say }, or {} without a usable answer.
  async planHelp(found, helpers) {
    const { boss } = getContext(this).behaviors;
    const list = found.map(({ name, kind, at, why, times }, index) =>
      `${index + 1}. ${kind} ${name} at ${Math.round(at.x)} `
        + `${Math.round(at.y)} ${Math.round(at.z)} ${why}`
        + (times ? `, helped ${times} times today` : ""));
    const who = helpers.map((npc) => {
      const { x, z } = npc.bot.entity.position;
      return `${npc.name} at ${Math.round(x)} ${Math.round(z)}`
        + (npc.busy ? `, ${npc.busy.label}` : ", free");
    });
    try {
      const raw = await chatLLM({ ...this.cfg.llm,
        model: boss?.model ?? this.cfg.llm.model },
      `You are ${this.name}, the mayor. Your audit found villagers and iron `
        + "golems in trouble. Send one helper to each: near ones and free "
        + "ones first, the work shared out. Output ONLY JSON: {\"assign\": "
        + "{\"1\": \"<helper>\"}, \"say\": \"<one friendly sentence to the "
        + "town about it>\"}",
      `In trouble:\n${list.join("\n")}\nHelpers:\n${who.join("\n")}`,
      { maxTokens: 500, timeoutMs: 60000 });
      return JSON.parse(raw.replace(/^[^{]*/, "").replace(/[^}]*$/, ""));
    } catch (error) {
      log(this.name, "audit plan failed:", error.message);
      return {};
    }
  },

  // Goes to a villager or golem in trouble and frees it. Returns what it
  // did.
  async freeStuck({ finding }) {
    const { team, townAudit } = getContext(this);
    this.busy = { label: `helping ${finding.name}` };
    const at = await townAudit.where(finding.uuid);
    if (!at) return `${finding.name} is gone`;
    if (flat(this.bot.entity.position, at) <= WALK) {
      await this.walkRoute(at, { label: finding.name, noPaths: true });
    }
    if (this.cancel) return "stopped";
    // somebody else may have helped, or it moved on
    const now = await townAudit.where(finding.uuid);
    if (!now || !await townAudit.trouble(finding, now)) {
      return `${finding.name} is fine again`;
    }
    const done = await townAudit.free(finding);
    const label = `${finding.name} ${finding.why}: `
      + (done ?? "could not be helped");
    team.addWork({ by: this.name, type: "audit", label, x: at.x, z: at.z,
      status: done ? "done" : "failed" });
    return label;
  },
};

module.exports = { townAuditMethods };
