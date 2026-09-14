// Test runner executing all unit and integration tests across the ai-bots codebase
const { run } = require("node:test");
const { spec } = require("node:test/reporters");
const path = require("path");
const fs = require("fs");

const testDir = __dirname;
const files = fs.readdirSync(testDir)
  .filter((f) => f.endsWith(".test.js"))
  .map((f) => path.join(testDir, f));

console.log(`Discovered ${files.length} test suites:`);
files.forEach((f) => console.log(`  - ${path.basename(f)}`));
console.log("");

run({ files })
  .on("test:fail", () => {
    process.exitCode = 1;
  })
  .compose(new spec())
  .pipe(process.stdout);
