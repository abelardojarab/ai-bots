const test = require("node:test");
const assert = require("node:assert/strict");
const { Todo, MAX_BLOCKED_HOURS, MAX_RETRIES } = require("../lib/todo");

test("Todo.add - parses explicit and natural language dependencies", () => {
  const todo = new Todo("mock");
  todo.data = { nextId: 1, items: [] };

  // 1. Explicit dependsOn option
  const t1 = todo.add("gather 32 oak logs", "DaddyAbe79");
  const t2 = todo.add("craft 10 doors", "DaddyAbe79", { dependsOn: [t1.id] });
  assert.equal(t1.dependsOn.length, 0);
  assert.deepEqual(t2.dependsOn, [t1.id]);

  // 2. Natural language parsing: "after #1"
  const t3 = todo.add("repair house doors after #2", "DaddyAbe79");
  assert.deepEqual(t3.dependsOn, [t2.id]);

  // 3. Natural language parsing: "depends on #1"
  const t4 = todo.add("make charcoal depends on #1", "DaddyAbe79");
  assert.deepEqual(t4.dependsOn, [t1.id]);
});

test("Todo.topologicalSort - orders tasks based on DAG dependencies", () => {
  const todo = new Todo("mock");
  todo.data = { nextId: 10, items: [] };

  // Setup diamond dependency:
  // t1 -> t2, t3 -> t4
  const t4 = todo.add("final assembly", "DaddyAbe79", { dependsOn: [12, 13] }); // id 10
  const t2 = todo.add("build left wing", "DaddyAbe79", { dependsOn: [14] });      // id 11
  const t3 = todo.add("build right wing", "DaddyAbe79", { dependsOn: [14] });     // id 12
  const t1 = todo.add("lay foundation", "DaddyAbe79", { dependsOn: [] });         // id 13
  // Renumber to match IDs for clarity
  t4.dependsOn = [t2.id, t3.id];
  t2.dependsOn = [t1.id];
  t3.dependsOn = [t1.id];

  const sorted = todo.topologicalSort(todo.open());
  const sortedIds = sorted.map((i) => i.id);

  // t1 must precede t2 and t3; t2 and t3 must precede t4
  assert.ok(sortedIds.indexOf(t1.id) < sortedIds.indexOf(t2.id));
  assert.ok(sortedIds.indexOf(t1.id) < sortedIds.indexOf(t3.id));
  assert.ok(sortedIds.indexOf(t2.id) < sortedIds.indexOf(t4.id));
  assert.ok(sortedIds.indexOf(t3.id) < sortedIds.indexOf(t4.id));
});

test("Todo.isReady & nextFor - respects prerequisite completion before task pickup", () => {
  const todo = new Todo("mock");
  todo.data = { nextId: 1, items: [] };

  const t1 = todo.add("smelt iron ingots", "DaddyAbe79", { assignee: "Mistral" });
  const t2 = todo.add("craft iron sword", "DaddyAbe79", { assignee: "Mistral", dependsOn: [t1.id] });

  // Before t1 is done, t2 is NOT ready
  assert.equal(todo.isReady(t1), true);
  assert.equal(todo.isReady(t2), false);

  // nextFor(Mistral) must return t1 first, NOT t2
  const nextJob1 = todo.nextFor("Mistral");
  assert.equal(nextJob1.id, t1.id);

  // Complete t1
  todo.update(t1.id, { status: "done" });

  // Now t2 is ready
  assert.equal(todo.isReady(t2), true);
  const nextJob2 = todo.nextFor("Mistral");
  assert.equal(nextJob2.id, t2.id);
});

test("Todo.isReady - cascades cancellation when prerequisite fails or cancels", () => {
  const todo = new Todo("mock");
  todo.data = { nextId: 1, items: [] };

  const t1 = todo.add("acquire netherite scrap", "DaddyAbe79");
  const t2 = todo.add("upgrade sword to netherite", "DaddyAbe79", { dependsOn: [t1.id] });

  todo.update(t1.id, { status: "cancelled" });

  // t2 cannot be executed and automatically cascades to abandoned
  assert.equal(todo.isReady(t2), false);
  const updatedT2 = todo.get(t2.id);
  assert.equal(updatedT2.status, "abandoned");
  assert.ok(updatedT2.notes.some((n) => n.includes("prerequisite")));
});

test("Todo.topologicalSort - handles circular dependencies gracefully without infinite loop", () => {
  const todo = new Todo("mock");
  todo.data = { nextId: 1, items: [] };

  const tA = todo.add("task Alpha", "DaddyAbe79");
  const tB = todo.add("task Beta", "DaddyAbe79", { dependsOn: [tA.id] });
  tA.dependsOn = [tB.id]; // circular cycle!

  const sorted = todo.topologicalSort(todo.open());
  assert.equal(sorted.length, 2, "must return all tasks without crashing");
  assert.ok(tA.notes.some((n) => n.includes("circular dependency")) || tB.notes.some((n) => n.includes("circular dependency")));
});

test("Todo.sweepBlocked - expires deadlocked tasks and prevents infinite blocked state", () => {
  const todo = new Todo("mock");
  todo.data = { nextId: 1, items: [] };

  // Task 1: Failed 3 times (max retries exceeded)
  const t1 = todo.add("broken task 1", "Gemini");
  t1.status = "blocked";
  t1.retries = 3;

  // Task 2: Blocked for 3 hours (> 2h timeout)
  const t2 = todo.add("stale blocked task 2", "Gemini");
  t2.status = "blocked";
  t2.retries = 1;
  t2.blockedAt = Date.now() - 3 * 3600000;

  // Task 3: Blocked for 25 minutes (cooldown elapsed, retries < 3) -> auto-reopen
  const t3 = todo.add("transient blocked task 3", "Mistral");
  t3.status = "blocked";
  t3.retries = 1;
  t3.blockedAt = Date.now() - 25 * 60000;

  const swept = todo.sweepBlocked();

  assert.equal(swept.length, 3);
  assert.equal(todo.get(t1.id).status, "abandoned", "task 1 must be abandoned after max retries");
  assert.equal(todo.get(t2.id).status, "abandoned", "task 2 must be abandoned after 2h timeout");
  assert.equal(todo.get(t3.id).status, "open", "task 3 must be reopened for auto-retry");
});

test("Todo.nextFor - applies role suitability bidding", () => {
  const todo = new Todo("mock");
  todo.data = { nextId: 1, items: [] };

  const tFarm = todo.add("harvest ripe wheat and feed animals", "DaddyAbe79");
  const tCraft = todo.add("bake bread and craft items in workshop", "DaddyAbe79");

  // Mistral should win the farming task due to role match
  const mistralTask = todo.nextFor("Mistral");
  assert.equal(mistralTask.id, tFarm.id);

  // Qwen should win the crafting task due to role match
  const qwenTask = todo.nextFor("Qwen");
  assert.equal(qwenTask.id, tCraft.id);
});

test("Todo.nextFor - gives building and repairs to Glimmer alone", () => {
  for (const job of ["finish building the bridge", "repairing the market",
    "fix the barn", "more lighting at the pier", "a torch by the gate",
    "smelting ore", "widen the road", "new lanterns", "mining trip"]) {
    const todo = new Todo("mock");
    todo.data = { nextId: 1, items: [] };
    const first = todo.add("walk to the pier", "DaddyAbe79");
    const work = todo.add(job, "DaddyAbe79");
    assert.equal(todo.nextFor("Glimmer").id, work.id, job);
    assert.equal(todo.nextFor("Mistral").id, first.id, job);
  }
});

test("Todo.nextFor - applies proximity bidding to closest bot", () => {
  const todo = new Todo("mock");
  todo.data = { nextId: 1, items: [] };

  // Task located near stadium (z=160)
  const tStadium = todo.add("walk around the stadium field", "DaddyAbe79");
  // Task located near north gate (z=-8)
  const tNorth = todo.add("inspect north gate entrance", "DaddyAbe79");

  const places = {
    stadium: { x: 0, z: 160 },
    "north gate": { x: -36, z: -8 },
  };

  // Bot A is at z=155 (near stadium)
  const botANext = todo.nextFor("Mistral", { pos: { x: 0, z: 155 }, allPlaces: places });
  assert.equal(botANext.id, tStadium.id, "Bot near stadium should bid higher on stadium task");

  // Bot B is at z=-5 (near north gate)
  const botBNext = todo.nextFor("Qwen", { pos: { x: -30, z: -5 }, allPlaces: places });
  assert.equal(botBNext.id, tNorth.id, "Bot near north gate should bid higher on north gate task");
});
