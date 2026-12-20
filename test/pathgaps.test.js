const test = require("node:test");
const assert = require("node:assert/strict");
const { pathGaps } = require("../lib/pathgaps");

const keys = (cells) => cells.map(([x, , z]) => `${x},${z}`).sort();

test("fills one and two missing cells in a straight path", () => {
  assert.deepEqual(keys(pathGaps([[0, 68, 0], [2, 68, 0]])), ["1,0"]);
  assert.deepEqual(keys(pathGaps([[0, 68, 0], [3, 68, 0]])), ["1,0", "2,0"]);
});

test("leaves a gap of three or more alone (that is two paths, not a hole)", () => {
  assert.deepEqual(pathGaps([[0, 68, 0], [4, 68, 0]]), []);
});

test("a diagonal step gets one corner cell", () => {
  const g = pathGaps([[0, 68, 0], [1, 68, 1]]);
  assert.equal(g.length, 1);
  assert.ok(["1,0", "0,1"].includes(keys(g)[0]));
});

test("a continuous path has no gaps and keeps its height", () => {
  assert.deepEqual(pathGaps([[0, 68, 0], [1, 68, 0], [2, 68, 0], [2, 68, 1]]), []);
  assert.deepEqual(pathGaps([[0, 70, 0], [2, 70, 0]]), [[1, 70, 0]]);
});
