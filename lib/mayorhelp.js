// The mayor's help for NPCs that cannot solve something: it says how, which
// becomes a rule for all of them (lib/lessons.js), and may give a job to try
// next. Its model is paid, so the questions are few.
const { log, chatLLM } = require("./core");
const { RULE_LIMITS } = require("./lessons");
const { jsonIn } = require("./ideas");

const HOUR = 3600000;
const TIMES = 2;             // failures of a kind of job before it is asked
const FAILED_WITHIN = 3 * HOUR;
const SAME_AGAIN = 6 * HOUR; // before it is asked about a kind of job again
const CODE_IDEAS = 20;       // ideas for the program that are kept
const PER_DAY = 8;           // questions, unless boss.helpPerDay says else
// walks are for the path fixer, and to-dos ask by themselves when blocked
const OWN_WAY = new Set(["walk", "todo", "todocheck"]);

class MayorHelp {
  constructor(context) {
    this.D = context;
    this.failures = [];      // { type, at }
  }

  // Notes that a job of an NPC failed, for reason. Asks the mayor when that
  // kind fails again and again. Returns its advice, or null.
  async failed({ npc, type, label, reason }, now = Date.now()) {
    if (OWN_WAY.has(type) || reason === "stopped") return null;
    this.failures = this.failures.filter(({ at }) =>
      now - at < FAILED_WITHIN);
    this.failures.push({ type, at: now });
    if (this.failures.filter((one) => one.type === type).length < TIMES) {
      return null;
    }
    return this.ask({ npc, type, problem: `the job "${type}" `
      + `(${label || "no details"}) failed again: ${reason}` }, now);
  }

  // Returns whether the mayor may be asked now, about a kind of job if any.
  mayAsk(type, now) {
    const { state, behaviors } = this.D;
    const asked = state.mayorAsked = (state.mayorAsked ?? [])
      .filter(({ at }) => now - at < 24 * HOUR);
    return asked.length < (behaviors.boss?.helpPerDay ?? PER_DAY)
      && !(type && asked.some((one) =>
        one.type === type && now - one.at < SAME_AGAIN));
  }

  // Asks the mayor how the NPC solves a problem, with a kind of job if it is
  // about one. The answer becomes a rule, and a to-do of the NPC if there is
  // something to try. Returns the advice, or null without one or a problem.
  async ask({ npc, type = null, problem }, now = Date.now()) {
    const { team, behaviors, state, inventory, lessons, todo } = this.D;
    const mayor = team.get(behaviors.roles?.mayor);
    if (!problem?.trim() || !npc || !mayor || npc === mayor
      || !this.mayAsk(type, now)) {
      return null;
    }
    state.mayorAsked.push({ type, at: now });
    this.D.saveState();
    const ideas = await this.D.ideas.forProblem(problem);
    let answer;
    try {
      const raw = await chatLLM({ ...mayor.cfg.llm,
        model: behaviors.boss?.model ?? mayor.cfg.llm.model },
      `You are ${mayor.name}, the mayor and master engineer of a Minecraft `
        + "town. A helper cannot solve something and asks you how. Find the "
        + "likely cause and say what to do instead, with what the town has. "
        + `${RULE_LIMITS}The advice and the task keep to that too. `
        + "Output ONLY JSON: {\"advice\": \"<1-2 friendly sentences to "
        + "the helper>\", \"rule\": \"<When <situation>, <what every "
        + "helper does next time>; at most 30 words, about the game, "
        + "not software>\", \"task\": \"<one concrete instruction to try "
        + "now, or empty>\"}",
      `Helper: ${npc.name}\nProblem: ${problem}\n`
        + `Recent work: ${team.recentWork(12)}\n`
        + `Your rules so far: ${lessons.rulesText() || "none"}\n`
        + inventory.summary(30) + (ideas
        ? `\nWhat your adviser found on the internet: ${ideas}` : ""),
      { maxTokens: 800, timeoutMs: 90000 });
      answer = jsonIn(raw);
    } catch (error) {
      log(mayor.name, "help failed:", error.message);
      return null;
    }
    const text = (value) => (typeof value === "string" ? value.trim() : "");
    const advice = text(answer.advice).slice(0, 300);
    if (!advice) return null;
    lessons.addRule({ text: answer.rule, by: mayor.name });
    const task = text(answer.task).slice(0, 180);
    if (task && !todo.open().some((open) =>
      open.text.toLowerCase() === task.toLowerCase())) {
      todo.add(task, `${mayor.name} (boss)`, { assignee: npc.name });
    }
    team.addWork({ by: mayor.name, type: "advise", status: "done",
      label: `helped ${npc.name} with ${problem.slice(0, 80)}: ${advice}` });
    await mayor.say(`${npc.name}, ${advice}`, { routine: true });
    return advice;
  }

  // Asks the mayor for better rules, given the ideas found. Returns its
  // answer ({ rules, code }), or null without a usable one.
  async rulesFrom(mayor, found) {
    const { behaviors, lessons } = this.D;
    try {
      return jsonIn(await chatLLM({ ...mayor.cfg.llm,
        model: behaviors.boss?.model ?? mayor.cfg.llm.model },
      `You are ${mayor.name}, the mayor of a Minecraft town run by AI bots. `
        + "Once a week you improve the rules of your helpers with ideas from "
        + "other projects. Output ONLY JSON: {\"rules\": [\"<When <situation>, "
        + "<what to do>; at most 30 words, about the game>\"], \"code\": "
        + "[\"<idea that needs a change of the bots' program> (<project>)\"]}. "
        + "At most 3 of each, only what helps with what goes wrong. A better "
        + `rule on the same matter replaces the old one. ${RULE_LIMITS}`,
      `Your rules:\n${lessons.rulesText() || "none"}\n`
        + `Jobs that fail: ${lessons.statsText()}\nLessons:\n`
        + `${lessons.summary(8)}\nIdeas of other projects:\n${found}`,
      { maxTokens: 1000, timeoutMs: 120000 }));
    } catch (error) {
      log(mayor.name, "no rules from the ideas:", error.message);
      return null;
    }
  }

  // The mayor compares its rules with how other projects do it (lib/ideas.js)
  // and improves them. What needs new code is kept for the players, in
  // state.codeIdeas. Returns what came of it; without ideas or a usable
  // answer it is tried again a day later.
  async improveRules(mayor) {
    const { team, behaviors, state, lessons, ideas } = this.D;
    team.mark("ruleIdeas"); // also when it was started by hand
    const turn = state.ruleLooks ?? 0;
    const found = await ideas.fromGitHub(turn);
    const answer = found && await this.rulesFrom(mayor, found);
    if (!answer) {
      const { everyDays } = behaviors.ruleIdeas ?? {};
      if (everyDays > 0) {
        team.schedule.ruleIdeas = Date.now() - (everyDays - 1) * 24 * HOUR;
        team.persist();
      }
      return "found no ideas on GitHub";
    }
    state.ruleLooks = turn + 1;
    const list = (value) => (Array.isArray(value) ? value : [])
      .filter((text) => typeof text === "string" && text.trim()).slice(0, 3);
    const rules = list(answer.rules)
      .filter((text) => lessons.addRule({ text, by: mayor.name }));
    const code = list(answer.code).map((text) => text.trim().slice(0, 240));
    state.codeIdeas = [...state.codeIdeas ?? [], ...code].slice(-CODE_IDEAS);
    this.D.saveState();
    const label = `ideas from GitHub: ${rules.length} new rules`
      + (code.length ? `; for the program: ${code.join("; ")}` : "");
    team.addWork({ by: mayor.name, type: "ideas", label, status: "done" });
    if (team.humans().length) await mayor.say(label);
    return label;
  }
}

module.exports = { MayorHelp };
