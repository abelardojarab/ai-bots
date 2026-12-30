// Reads the redstone machines of the town (machines.json at the
// repo root) with load() and validates a machine's `test.check`
// with parseCheck(). checkAll() runs the checks through RCON and
// writes the results to machine_tests.json, never machines.json.
const path = require("path");
const { rcon, readJSON, writeJSON } = require("./core");

const FILE = path.join(__dirname, "..", "machines.json");
const STATE_FILE = path.join(__dirname, "..", "machine_tests.json");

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

// Classifies one RCON reply: a pass, a fail, a chunk that is not
// loaded (inconclusive, not a failure), or unknown when RCON gave
// nothing usable -- null, empty, other text. The pass/fail
// matchers are anchored to the game's "Test passed" and "Test
// failed"; "not loaded" matches its "That position is not
// loaded". Unlike the looser /passed/i
// in lib/gates.js.
function classify(reply) {
  if (typeof reply !== "string") return "unknown";
  const text = reply.trim();
  if (/^Test passed\b/i.test(text)) return "pass";
  if (/^Test failed\b/i.test(text)) return "fail";
  if (/not loaded/i.test(text)) return "unloaded";
  return "unknown";
}

// Runs every record's `test.check` through io.rcon (live RCON by
// default), records {at, result, notes} per machine in the state
// file (machine_tests.json at the repo root) and returns
// {checked, failures, skipped}: failures holds only real fails, each
// carrying its entry as lastTest for the caller. Records with a
// null check are skipped (counted in skipped, not checked). Per
// `and` part, a fail beats unloaded, which beats unknown,
// which beats pass. An unloaded part ends the check: entities there
// read as missing, so a later part could fail a healthy machine.
// A check that parseCheck refuses, or a missing one, is recorded
// failed, not run. If every reply was null, empty or an error --
// RCON down -- returns {rconDown: true} and writes nothing. A
// failed read or a file that is not an array returns {checked: 0,
// failures: [], skipped: 0} and writes nothing. A failed
// writeJSON propagates. Gates are tested by their read only, never
// toggled.
async function checkAll(io = { rcon }, file = FILE, stateFile = STATE_FILE) {
  const data = load(file);
  if (!Array.isArray(data)) return { checked: 0, failures: [], skipped: 0 };
  const now = new Date().toISOString();
  const failures = [], results = {};
  let checked = 0, skipped = 0, attempts = 0, answered = 0;
  for (const machine of data) {
    const check = machine.test?.check;
    if (check === null) { skipped += 1; continue; }
    checked += 1;
    const parts = parseCheck(check);
    if (!parts) {
      const entry = { at: now, result: "fail",
        notes: `refused: check is not a read-only execute if chain`
          + ` (${check || "none"})` };
      results[machine.name] = entry; machine.lastTest = entry;
      failures.push(machine);
      continue;
    }
    const replies = [];
    let result = "pass", errorNote = null;
    for (const part of parts) {
      let reply;
      try {
        reply = await io.rcon(part);
      } catch (error) {
        attempts += 1;
        errorNote = `rcon error: ${error.message}`;
        if (result === "pass") result = "unknown";
        break;
      }
      attempts += 1;
      if (typeof reply === "string" && reply.trim()) answered += 1;
      const outcome = classify(reply);
      if (outcome === "fail") result = "fail";
      else if (outcome === "unloaded" && result !== "fail") result = "unloaded";
      else if (outcome === "unknown" && result === "pass") result = "unknown";
      replies.push(String(reply ?? "").trim());
      if (outcome === "unloaded") break;
    }
    const entry = { at: now, result,
      notes: [...replies, ...(errorNote ? [errorNote] : [])]
        .filter(Boolean).join(" ") };
    results[machine.name] = entry; machine.lastTest = entry;
    if (result === "fail") failures.push(machine);
  }
  if (attempts && !answered) return { rconDown: true };
  if (Object.keys(results).length) {
    const state = readJSON(stateFile, {});
    const previous = typeof state === "object" && !Array.isArray(state)
      ? state : {};
    writeJSON(stateFile, { ...previous, ...results });
  }
  return { checked, failures, skipped };
}

module.exports = { load, parseCheck, checkAll };
