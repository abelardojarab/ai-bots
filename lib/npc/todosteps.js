// The steps of a to-do that is written as a sentence: after each one the
// NPC's own model sees what came of it, and says what is next.
const { log, chatLLM } = require("../core");
const { getContext } = require("../context");
const { areaReport } = require("../perception");
const { ACTIONS } = require("./actionlist");
const { labelOf, readAction } = require("./actiontext");
const { minutesIn, tripMinutes } = require("./chores");
const { tripBlocks } = require("./stewardship");

const MAX_STEPS = 5;    // for one try at a to-do
// actions for a player who is there, or that ask a player first
const FOR_PLAYERS = new Set(["come", "tp", "lead", "follow", "emote", "look",
  "give", "play", "improve", "event", "news", "rename", "undo", "move",
  "reroute"]);

// Returns whether a to-do's step can be the action: only what leaves an
// entry in the work log, for the next decision, and needs no player.
function isStep(name) {
  const { LEDGER, OWN_LOG } = require("./actions"); // loads after this file
  return (LEDGER.has(name) || OWN_LOG.has(name)) && !FOR_PLAYERS.has(name);
}

// Returns the lines about the actions that a to-do's step can be.
const stepList = () => ACTIONS.filter((line) =>
  isStep(line.match(/^ACTION: ([a-z]+)/)[1])).join("\n");

// Returns a work entry as the model reads it.
const stepText = ({ label, status, result }) =>
  `${label} -> ${status}${result ? `: ${result}` : ""}`;

// Returns the entries that are more than a walk.
const workOf = (entries) => entries.filter(({ type }) => type !== "goto");

// Jobs that one done entry of a to-do covers, however the next step words
// them. Actions that pick a target are left out, for a to-do can need several:
// collect milk and eggs, feed cows and pigs, harvest wheat and carrots.
const WHOLE_JOB = new Set(["mine", "fish", "farm", "garden", "animals",
  "villagers", "maintenance", "labels", "design"]);
// types that are one job for a to-do: a build and a design both put up what it
// asks for. A pen patrol and animal care are one on purpose, either done stops
// the other; penPatrol() logs its round as "animals".
const JOB_OF = new Map([["build", "design"], ["penpatrol", "animals"]]);
const jobOf = (type) => JOB_OF.get(type) ?? type;
// how much of a job the text after its type asks for, where that counts
const AMOUNT = {
  mine: (text) => tripBlocks(text.split(/\s+/)[0]),   // the task's arg
  fish: (text) => tripMinutes(minutesIn(text)),
};
const amountOf = (job, text) => AMOUNT[job]?.(text) ?? 0;
// Returns the text after the type in an entry's label, or "" when the label
// does not start with the type.
const textOf = ({ type, label }) =>
  (label?.startsWith(`${type} `) ? label.slice(type.length + 1) : "");

// Returns whether the action would do a whole job again: one of the done
// entries is of the same job, with at least the amount that it asks for.
function repeats({ type, text }, entries) {
  const job = jobOf(type);
  if (!WHOLE_JOB.has(job)) return false;
  const amount = amountOf(job, text);
  return entries.some((entry) => entry.status === "done"
    && jobOf(entry.type) === job && amountOf(job, textOf(entry)) >= amount);
}

const WALKED = "I only walked there";

// Returns whether the entries are only walks and the to-do, as it was first
// asked, wants more than that: the mayor may have rewritten it since.
const onlyWalked = ({ text, asked = text }, entries) => entries.length > 0
  && !workOf(entries).length
  && !/^(go ?to|visit|walk)\b(?!.*\b(and|then)\b)/i.test(asked);

// Returns { done } with the result or { stuck } with the reason, from the
// last work in the entries: for when the model gives no answer.
function lastWork(entries) {
  const work = workOf(entries);
  const { status, result } = work.at(-1) ?? entries.at(-1);
  if (status !== "done") return { stuck: result ?? "it didn't work" };
  return work.length ? { done: result } : { stuck: WALKED };
}

const todoStepMethods = {
  // Asks the NPC's model what is next in a to-do after the work entries.
  // Returns { done } or { stuck } with the reason, { action } as
  // dispatchAction() takes it, or null without a usable answer.
  async nextStep(item, entries) {
    const { team } = getContext(this);
    let reply;
    try {
      reply = await chatLLM(this.cfg.llm, `You are ${this.name}, a helper in `
        + "the Minecraft town Wolf Ridge, in the middle of a job from the "
        + "to-do list. You see what your steps so far did. Decide what comes "
        + "next.\nAnswer with two lines. The first:\n"
        + "OPEN: <the parts of the job that no step did yet, or nothing>\n"
        + "The second is one of these:\n"
        + "DONE: <why> - the steps did what the job asks for, as far as the "
        + "actions below can. Also when a check found all in order.\n"
        + "ACTION: <action> - the next step, when an important part of the "
        + "job is still open.\n"
        + "IMPOSSIBLE: <why> - the job is not done, and no action below can "
        + "bring it further.\n"
        + "Rules: walking to a place is not doing the work there. Every "
        + "action walks to where its work is by itself, so after a walk take "
        + "the action that does the work. A step that worked is not repeated. "
        + "A step that failed or found nothing did not do the work: try "
        + "another way, or get what it lacked and then do it again.\n"
        + `The actions:\n${stepList()}`,
      `The job: ${item.text}\n`
        + (item.asked ? `As it was first asked: ${item.asked}\n` : "")
        + "Your steps so far:\n"
        + entries.map((entry, index) => `${index + 1}. ${stepText(entry)}`)
          .join("\n")
        + `\nAround you now: ${areaReport(team, this.bot.entity.position).text}`
        + "\nWhat comes next?", { maxTokens: 250, timeoutMs: 60000 });
    } catch (error) {
      log(this.name, `no next step for to-do #${item.id}:`, error.message);
      return null;
    }
    // some models set the line in bold or as code
    const [, word, rest] = reply.replace(/[*`]/g, "")
      .match(/^\W*(DONE|ACTION|IMPOSSIBLE)\b[\s:]*(.*)$/m) ?? [];
    if (word === "DONE") return { done: rest || "all of it" };
    if (word === "IMPOSSIBLE") {
      return { stuck: rest || "I found no way to do it" };
    }
    // the model may copy the explanation after the action too
    const [, name, more] =
      rest?.split(" - ")[0].match(/^([a-z]+)\s*(.*)$/i) ?? [];
    return name && isStep(name.toLowerCase())
      ? { action: [null, name.toLowerCase(), more.trim()] } : null;
  },

  // Returns whether a to-do was closed or given to another NPC meanwhile.
  // One that the scheduler reopened after an hour is still this NPC's.
  lostTodo({ status, assignee }) {
    return ["done", "cancelled", "abandoned"].includes(status)
      || Boolean(assignee && assignee !== this.name);
  },

  // Goes on with a to-do after the work entries of its todocheck task.
  // Returns { going } when a next step is queued, { done } or { stuck }
  // with the reason, or null when it was interrupted: a "stop" and bedtime
  // set cancel, and the to-do may be closed or given away (lostTodo).
  async goOn(check, item, entries) {
    this.busy = { label: `thinking about to-do #${item.id}` };
    const next = await this.nextStep(item, entries);
    if (this.cancel || this.lostTodo(item)) return null;
    // a job may be only a visit, but what all failed is not done
    const work = workOf(entries);
    if (next?.done && (work.length ? work : entries)
      .some(({ status }) => status === "done")) return next;
    if (next?.stuck) return next;
    if (!next?.action) return lastWork(entries);
    const asked = readAction(next.action, item.text);
    const wanted = labelOf(asked);
    if (entries.some((entry) => entry.status === "done"
      && [entry.type, entry.label].includes(wanted))
      || repeats(asked, entries)) return lastWork(entries);
    if (check.step >= MAX_STEPS) {
      const did = entries.map(({ label }) => label).join(", ");
      return { stuck: `not finished after ${did}; next: ${wanted}` };
    }
    await this.dispatchAction(next.action, item.by, item.text,
      { depth: 1, fromTodo: item.id });
    if (!this.queue.some(({ todo }) => todo === item.id)) {
      return { stuck: `could not start ${wanted}` };
    }
    getContext(this).todo.update(item.id,
      { status: "working", assignee: this.name },
      `${this.name} next: ${wanted}`);
    log(this.name, `to-do #${item.id}, step ${check.step + 1}: ${wanted}`);
    this.enqueue({ ...check, step: check.step + 1 });
    return { going: wanted };
  },
};

module.exports = { todoStepMethods, stepList, onlyWalked, WALKED };
