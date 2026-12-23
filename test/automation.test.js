const test = require("node:test");
const assert = require("node:assert/strict");
const { automationReport, machineLabel } = require("../lib/automation");

const NOW = 10 * 24 * 3600000;
const HOUR = 3600000;
// count done entries of a work-log type, started hoursAgo before NOW
const done = (type, count, hoursAgo = 1) => Array.from({ length: count },
  () => ({ type, status: "done", started: NOW - hoursAgo * HOUR }));
const report = (input) => automationReport({ places: {}, projects: [],
  villagers: [], work: [], now: NOW, ...input });

// machines come from place names, sign text and finished projects only
test("finds machines in place names, signs and finished projects", () => {
  const { text } = report({
    places: { "garde-manger": { desc: "sign: copper golems / sort" },
      "cuisine auto-smokers": { desc: "" } },
    projects: [{ label: "iron golem farm", status: "done" },
      { label: "sugar cane piston farm", status: "working" }],
  });
  assert.match(text, /copper golem sorter \(garde-manger\)/);
  assert.match(text, /auto smelter \(cuisine auto-smokers\)/);
  assert.match(text, /iron golem farm \(iron golem farm\)/);
  assert.match(text, /missing: auto crop farm, sugar cane piston farm\./);
});

// it is recorded as done, so that it can be undone
test("a project stopped halfway is no machine", () => {
  const projects = [{ label: "golem farm", status: "done", stopped: true }];
  assert.match(report({ projects }).text, /missing: iron golem farm/);
});

// the task's own words tell the machine, up to where it is to stand
test("a machine's label tells which one it is, and nothing else's does",
  () => {
    const iron = "Iron Works iron golem farm";
    for (const task of ["an iron golem farm by the wall",
      "a stand-by golem farm", "a by-pass golem farm",
      "a nearby golem farm"]) {
      assert.equal(machineLabel("Iron Works", task), iron, task);
    }
    assert.equal(machineLabel("The Golem Farm", "an iron golem farm"),
      "The Golem Farm");
    for (const where of ["near", "BESIDE", "behind", "by", "at", "next to",
      "in front of"]) {
      const task = `a shed ${where} the golem farm`;
      assert.equal(machineLabel("Shed", task), "Shed", where);
    }
    assert.equal(machineLabel("Shed", "near the golem farm, a shed"), "Shed");
  });

// the 40 characters end in the machine's name, which a cut would lose
test("a label has at most 40 characters and no spare space", () => {
  const long = "x".repeat(50);
  assert.equal(machineLabel(long, "a shed"), long.slice(0, 40));
  const smelter = (name) => machineLabel(name, "an auto smelter");
  assert.equal(smelter(long), `${long.slice(0, 27)} auto smelter`);
  assert.equal(smelter(`${long.slice(0, 26)} yy`),
    `${long.slice(0, 26)} auto smelter`);
  assert.equal(smelter(`${long.slice(0, 38)} auto smelter`),
    `${long.slice(0, 27)} auto smelter`);
  assert.equal(smelter(" "), "auto smelter");
});

// a place and a finished project of one name are one machine
test("every machine found lists each name once, and none is missing", () => {
  const { text } = report({
    places: { "golem farm": {}, "item sorter": {}, "auto farm": {},
      "auto smelter": {} },
    projects: [{ label: "golem farm", status: "done" },
      { label: "sugar cane piston farm", status: "done" }] });
  assert.match(text, /iron golem farm \(golem farm\);/);
  assert.match(text, /cane piston farm \(sugar cane piston farm\)\. Villager/);
  assert.doesNotMatch(text, /missing/);
});

// a chore needs MIN_CHORES done entries within the day, and a machine
// that could take it over, to count as a gap; the worst comes first, and
// the text names the top 5 chores
test("gaps take the last day's done chores a machine can do, the text the "
  + "top 5 of all", () => {
  const work = [...done("mining", 5), ...done("farm", 6),
    ...done("garden", 3), ...done("garden", 1, 24),
    { type: "garden", status: "done" },
    { type: "garden", status: "failed", started: NOW - HOUR },
    ...done("animals", 9), ...done("mine", 7), ...done("goto", 1)];
  const { gaps, text } = report({ work });
  assert.deepEqual(gaps.slice(0, 2), [
    'bots did "farm" by hand 6 times today; no auto crop farm',
    'bots did "mining" by hand 5 times today; no iron golem farm']);
  assert.equal(gaps.length, 3);
  assert.match(text,
    /last day: 9 animals, 7 mine, 6 farm, 5 mining, 3 garden\.$/);
});

// garden is a crop chore, and MIN_CHORES is five
test("garden goes to the auto crop farm at five a day", () => {
  assert.deepEqual(report({ work: done("garden", 5) }).gaps, [
    'bots did "garden" by hand 5 times today; no auto crop farm',
    "no copper golem sorter"]);
  assert.equal(report({ work: done("garden", 4) }).gaps.length, 1);
});

// the farm duty runs on a timer, auto farm or not
test("a chore whose machine exists gives no gap", () => {
  const { gaps } = report({ places: { "east auto farm": {} },
    work: done("farm", 7) });
  assert.deepEqual(gaps, ["no copper golem sorter"]);
});

// farmers need an auto farm, 3 villagers make a golem farm, and the town
// needs a sorter; the unemployed and nitwits trade nothing
test("farmers, villagers and no sorter give gaps until each machine is "
  + "built, and only workers count as traders", () => {
  const three = [{ profession: "farmer" }, { profession: "none" },
    { profession: "nitwit" }];
  assert.deepEqual(report({ villagers: three }).gaps, [
    "1 villager farmers but no auto crop farm for them",
    "no iron golem farm (3 villagers to run one)",
    "no copper golem sorter"]);
  assert.match(report({ villagers: [...three, {}] }).text,
    /traders: 1 farmer\./);
  const built = { "auto farm": {}, "golem farm": {}, "item sorter": {} };
  assert.deepEqual(report({ villagers: three, places: built }).gaps, []);
  assert.deepEqual(report({ villagers: three.slice(1) }).gaps,
    ["no copper golem sorter"]);
});

// an empty town: no machines, no traders, nothing done
test("an empty town reports none and only the sorter gap", () => {
  const { text, gaps } = report({});
  assert.match(text,
    /^machines built \(not checked\): none; missing: iron golem farm, /);
  assert.match(text, /traders: none\. Done by hand in the last day: nothing/);
  assert.deepEqual(gaps, ["no copper golem sorter"]);
});

test("the copper golem plan says to wax it", () => assert.match(
  JSON.stringify(require("../config/behaviors.json").automationPlans),
  /waxes it with honeycomb/));
