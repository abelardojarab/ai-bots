// The routine log on disk: its lines and its rotation.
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
