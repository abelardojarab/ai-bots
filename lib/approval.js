// Which world changes the mayor may start. It approves every new build,
// inside or outside the city walls, without asking anyone. Tearing down,
// replacing, moving or rerouting what exists may hit a player's own work:
// unless a player asked for it, the players have ANSWER_DAYS to say no.
const { machineToBuild, namesMachine } = require("./automation");

// what a job returns that asked a player first, and did no work yet
const WAITING = "waiting for confirmation";

// "replace the missing torches" is a repair
const CHANGE = new RegExp("\\b(reroute|move|demolish|undo|destroy"
  + "|tear down|remove|rebuild"
  + "|replace(?! (the |any |all )?(missing|broken|burnt)))\\b", "i");

// words that start a machine without calling it a build
const SET_UP = /\b(set ?up|install|make|create|assemble|put up)\b/i;
const setsUpMachine = (text) => SET_UP.test(text) && namesMachine(text);

// Returns whether text asks for something to be built, which a build or
// design action needs before it starts (dispatchAction()).
function asksForBuild(text) {
  return /\b(build|construct|make|create|design)\b/i.test(text)
    || setsUpMachine(text);
}

// Returns whether text asks for a machine to be built.
const startsMachine = (text) => asksForBuild(text) && !!machineToBuild(text);

// Returns whether a big project is open, claimed or in work: a to-do item
// the mayor approved, or any machine to build, whoever asked for it.
function bigProjectOpen(items) {
  return items.some((item) =>
    ["open", "working", "claimed"].includes(item.status)
    && (item.mayorApproved || startsMachine(item.text)));
}

// Returns whether name, as in an item's "by" ("Gemini (boss)"), is a
// player's: not empty, and not one isNpc(name) says is a bot's.
function isPlayer(name, isNpc) {
  const plain = String(name ?? "").trim().replace(/\s*\(.*\)$/, "");
  return plain !== "" && !isNpc(plain);
}

// Returns whether a player already asked for task: a to-do item not
// cancelled, written by someone named whom isNpc(name) says is not one of
// the bots (a bot's own item, such as "fix the cottage stairs", is no
// player's consent to demolish the cottage, and an item with no author is
// nobody's), whose text has one of task's words of 5 letters or more.
function playerAsked(items, task, isNpc) {
  const words = task.toLowerCase().split(/\W+/)
    .filter((word) => word.length > 4);
  return items.some((item) => {
    if (item.status === "cancelled" || !isPlayer(item.by, isNpc)) {
      return false;
    }
    const text = item.text.toLowerCase();
    return words.some((word) => text.includes(word));
  });
}

// Returns task with the mayor's spot ({ x, z }) for it, which the NPC that
// does the task only learns from its text; task as it is when x or z is
// not a number or the text has both.
function withSpot(task, { x, z }) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return task;
  const numbers = (task.match(/-?\d+/g) ?? []).map(Number);
  const at = numbers.indexOf(x);
  const named = at >= 0 && numbers.includes(z, at + 1);
  return named ? task : `${task} at ${x} ${z}`;
}

// Returns whether task changes what exists although no player asked for it
// (items and isNpc as for playerAsked()): the players are asked first.
function needsAnswer(items, task, isNpc) {
  return CHANGE.test(task) && !playerAsked(items, task, isNpc);
}

// Returns what a review does with the queue, the "proposed" items: waiting
// has those that need an answer and were created less than ANSWER_DAYS ago
// (or at an unknown time), start is the oldest of the others; null when
// there is none, or while a big project is on.
const ANSWER_DAYS = 3;
function fromQueue(items, isNpc, now = Date.now()) {
  const queue = items.filter((item) => item.status === "proposed");
  const waiting = queue.filter((item) => needsAnswer(items, item.text, isNpc)
    && !(now - Date.parse(item.created) >= ANSWER_DAYS * 24 * 3600000));
  const next = queue.find((item) => !waiting.includes(item));
  return { waiting, start: bigProjectOpen(items) ? null : next ?? null };
}

// Returns whether task repeats a queued project: a "proposed" item whose
// text holds task's first MATCH_CHARS characters, or whose first
// MATCH_CHARS characters task holds (a short text that the task extends),
// both trimmed and in any case. A blank task or item text matches nothing.
// Assigning such a task as a job would start it before its turn.
const MATCH_CHARS = 30;
function isQueued(items, task) {
  const wanted = task.trim().toLowerCase();
  if (!wanted) return false;
  return items.some((item) => {
    const text = item.text.trim().toLowerCase();
    return item.status === "proposed" && text !== ""
      && (text.includes(wanted.slice(0, MATCH_CHARS))
        || wanted.includes(text.slice(0, MATCH_CHARS)));
  });
}

const FILLER = new Set(["the", "and", "then", "from", "for", "with", "into",
  "near", "that", "this", "them", "they", "their", "back", "out", "its",
  "all", "any", "use", "using", "while", "after", "before", "where", "when",
  "also", "only"]);
// Returns the words and numbers that say what a job is about, in order.
function keyWords(text) {
  const words = text.toLowerCase()
    .match(/(?<![a-z0-9])-\d+|[a-z0-9]*\d[a-z0-9]*|[a-z]{3,}/g);
  return (words ?? []).filter((word) => !FILLER.has(word));
}

// The mayor rewords a job that it assigns again. In the town's to-do list
// of 2026-12-25 most such repeats shared this part or more of the key words
// of the shorter text; a different job shared two thirds.
const SAME_JOB = 0.75;
// fewer shared words than this do not tell two jobs apart
const MIN_SHARED = 5;
// a spot, an amount, an id, a side or a crop: what tells like jobs apart
const TELLING = new RegExp("\\d|^(north|south|east|west|wheat|carrots?"
  + "|potato(es)?|beetroots?)$");
// Returns whether two texts ask for the same job: reworded, or the same
// words with a spot ("at 3 4") added to one of them.
function sameJob(one, other) {
  const texts = [keyWords(one), keyWords(other)];
  // "10 10" is not "10 80", nor is "10 20" the spot "20 10"
  const [spot, otherSpot] = texts.map((words) =>
    words.filter((word) => /\d/.test(word)));
  if (spot.length === otherSpot.length
    && spot.join() !== otherSpot.join()) return false;
  const [few, many] = texts.map((words) => new Set(words))
    .sort((a, b) => a.size - b.size);
  const shared = [...few].filter((word) => many.has(word)).length;
  // each names something telling that the other does not
  const only = (words, others) =>
    [...words].some((word) => TELLING.test(word) && !others.has(word));
  if (only(few, many) && only(many, few)) return false;
  if (shared >= MIN_SHARED && shared / few.size >= SAME_JOB) return true;
  return shared > 0 && shared === few.size
    && [...many].every((word) => few.has(word) || /^-?\d+$/.test(word));
}

// Returns the proposals ({ task }) a review makes, at most fits: the
// mayor's own first, less a slot for each of upgrades (what the build
// research suggests), then the upgrades. One without a task, or whose
// first MATCH_CHARS characters are in known (lower-case texts of the
// items under way), is left out and takes no slot. None when fits is not
// positive.
function toPropose(own, upgrades, known, fits) {
  const isNew = (proposal) => {
    const task = String(proposal?.task ?? "").trim().toLowerCase();
    return task !== "" && !known.some((text) =>
      text.includes(task.slice(0, MATCH_CHARS)));
  };
  const cap = Math.max(0, fits);
  const extra = upgrades.filter(isNew).slice(0, cap);
  return [...own.filter(isNew).slice(0, cap - extra.length), ...extra];
}

const ABANDONED_HOURS = 24;
// Returns the to-dos abandoned in the last ABANDONED_HOURS before now
// (ms), the latest abandoned last. An item without a usable finish or
// update time is not recent.
function recentlyAbandoned(items, now = Date.now()) {
  const at = (item) => Date.parse(item.finished ?? item.updated);
  return items.filter((item) => item.status === "abandoned"
    && now - at(item) < ABANDONED_HOURS * 3600000)
    .sort((one, other) => at(one) - at(other));
}

// Returns whether task repeats a to-do abandoned in the last day: the
// same start (as isQueued) or the same job reworded (sameJob).
function repeatsAbandoned(items, task, now = Date.now()) {
  const gone = recentlyAbandoned(items, now);
  return isQueued(gone.map((item) => ({ ...item, status: "proposed" })), task)
    || gone.some((item) => sameJob(item.text, task));
}

const ABANDONED_CHARS = 600;
// Returns up to 5 "#id text (reason)" lines of recentlyAbandoned items,
// newest first, in at most ABANDONED_CHARS characters in all.
function abandonedLines(items, now = Date.now()) {
  const lines = [];
  let used = 0;
  for (const item of recentlyAbandoned(items, now).reverse().slice(0, 5)) {
    const why = String(item.notes?.at(-1) ?? "").replace(/^\d\d:\d\d /, "");
    const line = `#${item.id} ${item.text.slice(0, 90)} (${why.slice(0, 80)})`;
    if (used + line.length > ABANDONED_CHARS) break;
    used += line.length;
    lines.push(line);
  }
  return lines;
}

module.exports = {
  repeatsAbandoned, abandonedLines,
  ANSWER_DAYS, playerAsked, needsAnswer, fromQueue, isPlayer, isQueued,
  sameJob, toPropose, asksForBuild, startsMachine, bigProjectOpen,
  withSpot, WAITING
};
