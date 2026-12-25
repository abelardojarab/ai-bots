// The routine log on disk: its lines, its rotation and the mayor's digest.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os");
const path = require("node:path");
const { RoutineLog } = require("../lib/routinelog");

// Returns a file in a new directory that goes away after the test.
function newFile(context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "routine-"));
  context.after(() => fs.rmSync(directory, { recursive: true }));
  return path.join(directory, "routine.log");
}

test("add() writes one line per report and keeps 5 old files", (context) => {
  const file = newFile(context), log = new RoutineLog(file, 64);
  const files = () => fs.readdirSync(path.dirname(file)).sort();
  const read = (name) => fs.readFileSync(path.join(path.dirname(file), name),
    "utf8");
  log.add("Qwen", " report 1\nis done ");
  assert.match(read("routine.log"),
    /^\d{4}-\d\d-\d\dT[\d:.]+Z Qwen: report 1 is done\n$/);
  // two of these lines fit: 31 bytes each, and from r10 on 32
  for (let number = 2; number <= 14; number++) log.add("Q", `r${number}`);
  assert.deepEqual(files(), ["routine.1.log", "routine.2.log",
    "routine.3.log", "routine.4.log", "routine.5.log", "routine.log"]);
  assert.match(read("routine.log"), /^\S+ Q: r14\n$/);
  assert.match(read("routine.1.log"), /^\S+ Q: r12\n\S+ Q: r13\n$/);
  assert.match(read("routine.5.log"), /^\S+ Q: r4\n\S+ Q: r5\n$/);
});

test("digest() counts like reports since a time, trouble first", (context) => {
  const file = newFile(context), log = new RoutineLog(file);
  assert.deepEqual(log.digest(0), []);
  const now = Date.now();
  const line = (minutes, text) =>
    `${new Date(now - minutes * 60000).toISOString()} ${text}\n`;
  fs.writeFileSync(log.old(1), line(1500, "Qwen: too old")
    + line(50, "Qwen: baked bread")
    + line(40, "Qwen: planted 3 flowers at 5 70"));
  fs.writeFileSync(file, line(30, "Mistral: planted 3 flowers")
    + line(20, "Qwen: planted 12 flowers at 9 71")
    + line(10, "Mistral: Stuck again!")
    + "half a line");
  assert.deepEqual(log.digest(0), ["1x Mistral: Stuck again!",
    "2x Qwen: planted 12 flowers at 9 71", "1x Qwen: baked bread",
    "1x Mistral: planted 3 flowers"]);
  assert.deepEqual(log.digest(now - 20 * 60000),
    ["1x Mistral: Stuck again!", "1x Qwen: planted 12 flowers at 9 71"]);
  assert.deepEqual(log.digest(0, 59), ["1x Mistral: Stuck again!",
    "2x Qwen: planted 12 flowers at 9 71", "(2 more kinds of report)"]);
  assert.deepEqual(log.digest(0, 21), ["(4 more kinds of report)"]);
  fs.writeFileSync(file, line(9, "Qwen: back shortly").repeat(2)
    + line(8, "Gemini: audit: all plants wilt"));
  assert.deepEqual(log.digest(now - 10 * 60000),
    ["1x Gemini: audit: all plants wilt", "2x Qwen: back shortly"]);
  fs.writeFileSync(file, line(5, `Qwen: ${"failed ".repeat(50)}`));
  assert.deepEqual(log.digest(now - 6 * 60000)
    .map(({ length }) => length), ["1x ".length + 140]);
});
