// Reads the redstone machines of the town (machines.json at the
// repo root) with load() and validates a machine's `test.check`
// with parseCheck(). Nothing is run or written here.
const path = require("path");
const { readJSON } = require("./core");

const FILE = path.join(__dirname, "..", "machines.json");

const INT = "-?\\d+";
const ARG = "\\S+";

// Read-only conditions a check may use, in the exact Minecraft
// argument shape of each. Anything else after a condition (run,
// store, summon, function, as, at, positioned, ...) is refused.
// Each body is anchored once, below, so no shape can grow a
// prefix or a suffix.
const CONDITION_BODIES = [
  `block ${INT} ${INT} ${INT} ${ARG}`,
  `blocks ${INT} ${INT} ${INT} ${INT} ${INT} ${INT} `
    + `${INT} ${INT} ${INT} (?:all|masked)`,
  `entity ${ARG}`,
  `loaded ${INT} ${INT} ${INT}`,
  `biome ${INT} ${INT} ${INT} ${ARG}`,
  `dimension ${ARG}`,
  `predicate ${ARG}`,
  `items entity ${ARG} ${ARG} ${ARG}`,
  `items block ${INT} ${INT} ${INT} ${ARG} ${ARG}`,
  `score ${ARG} ${ARG} matches ${ARG}`,
  `score ${ARG} ${ARG} (?:<=|>=|<|=|>) ${ARG} ${ARG}`,
  `data block ${INT} ${INT} ${INT} ${ARG}`,
];
const CONDITIONS = CONDITION_BODIES.map(
  (body) => new RegExp(`^(?:${body})$`));

// Loads machines.json (or `file`) as parsed JSON, or null when the
// file is missing or not valid JSON. The parsed value is returned
// as-is (array, object or scalar); the shape is not checked here.
// Callers decide what null and non-array values mean.
function load(file = FILE) {
  return readJSON(file, null);
}

// Returns the parts of a check split on ` and ` (one or more
// spaces on each side), or null unless the whole check is a
// printable-ASCII string (0x20-0x7e) and every part is `execute`
// followed by one or more `if`/`unless` clauses matching
// CONDITIONS, with nothing else in the part. Coordinates are
// integers only (`-?\d+`, so no `~`, `^`, or decimals); every
// other argument is one non-space token. Outer spaces are
// trimmed; inner spacing is returned as written.
function parseCheck(check) {
  if (typeof check !== "string" || /[^\x20-\x7e]/.test(check)) {
    return null;
  }
  const parts = check.trim().split(/ +and +/);
  return parts.every(isSafePart) ? parts : null;
}

// Returns true when `part` is `execute` followed only by one or
// more read-only `if`/`unless` clauses. Assumes `parseCheck`
// already rejected non-strings and characters outside printable
// ASCII (0x20-0x7e).
function isSafePart(part) {
  const lead = /^execute +/.exec(part);
  if (!lead) return false;
  const rest = part.slice(lead[0].length);
  const clauses = [...rest.matchAll(/(?:^| )(if|unless) +/g)];
  if (!clauses.length || clauses[0].index !== 0) return false;
  return clauses.every((match, index) => {
    const start = match.index + match[0].length;
    const end = index + 1 < clauses.length
      ? clauses[index + 1].index : rest.length;
    return CONDITIONS.some(
      (pattern) => pattern.test(rest.slice(start, end).replace(/ +$/, "")));
  });
}

module.exports = { load, parseCheck };
