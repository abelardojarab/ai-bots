// Who approves a world change the mayor wants to make.
//  - the mayor: any build inside the city walls, and mines, redstone machines and layered farms anywhere;
//  - the player: any other build outside the walls, any build with no known spot, and tearing down, moving or
//    rerouting what already exists (it may be a player's own work), and
//    any change to an existing building (change set, as on the upgrades
//    the mayor's build research suggests: lib/buildresearch.js);
//  - nobody ("none"): everyday chores and repairs, such as harvesting a
//    machine. Setting one up (lib/automation.js's list) is a build.
const { machineToBuild, namesMachine } = require("./automation");

const BUILD = /\b(build|design|construct|library|tower|mansion|house|castle|bridge|district|farm building|wall|expand|extend)\b/i;
const CHANGE = /\b(reroute|move|demolish|undo|destroy|tear down|remove)\b/i;
const MAYOR_ANYWHERE = /\b(mine|mines|mining|branch mine|redstone|auto-?farm|automatic farm|(layered|tiered|stacked|multi-?level|multi-?layer|vertical) farm)\b/i;

// where a task would happen: x and z given with the task, coordinates written in it, or a known place it names
function spotOf(item, text, findPlace) {
  if (Number.isFinite(Number(item?.x)) && Number.isFinite(Number(item?.z)) && item.x !== null && item.z !== null) return { x: Number(item.x), z: Number(item.z) };
  const n = String(text).match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  if (n.length >= 3) return { x: n[0], z: n[2] };
  if (n.length === 2) return { x: n[0], z: n[1] };
  const p = findPlace?.(String(text))?.[1];
  return p && Number.isFinite(p.x) ? { x: p.x, z: p.z } : null;
}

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

function decide(text, spot, insideCity, change = false) {
  if (change || CHANGE.test(text)) return "player";
  if (MAYOR_ANYWHERE.test(text)) return "mayor";
  if (!BUILD.test(text) && !setsUpMachine(text)) return "none";
  return spot && insideCity?.(spot.x, spot.z) ? "mayor" : "player";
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
    const author = String(item.by ?? "").trim().replace(/\s*\(.*\)$/, "");
    if (item.status === "cancelled" || author === "" || isNpc(author)) {
      return false;
    }
    const text = item.text.toLowerCase();
    return words.some((word) => text.includes(word));
  });
}

// Returns whether task repeats a proposal still waiting for the player's
// OK: a "proposed" item whose text holds task's first MATCH_CHARS
// characters, or whose first MATCH_CHARS characters task holds (a short
// proposal that the task extends), both trimmed and in any case. A blank
// task or item text matches nothing. Assigning such a task as a job would
// skip that OK, which a building upgrade's "change" flag asked for but
// the item does not keep.
const MATCH_CHARS = 30;
function awaitingOK(items, task) {
  const wanted = task.trim().toLowerCase();
  if (!wanted) return false;
  return items.some((item) => {
    const text = item.text.trim().toLowerCase();
    return item.status === "proposed" && text !== ""
      && (text.includes(wanted.slice(0, MATCH_CHARS))
        || wanted.includes(text.slice(0, MATCH_CHARS)));
  });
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

module.exports = { spotOf, decide, playerAsked, awaitingOK, toPropose,
  asksForBuild, startsMachine, bigProjectOpen };
