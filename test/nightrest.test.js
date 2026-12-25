// The night: work that it interrupts goes on in the morning.
const test = require("node:test"), assert = require("node:assert/strict");
const { nightRestMethods } = require("../lib/npc/nightrest");

// Returns an NPC with what overrides sets.
function npc(overrides = {}) {
  const state = {};
  const ctx = { state, saves: 0, saveState() { ctx.saves++; } };
  return { ...nightRestMethods, name: "Mistral", queue: [], current: null,
    running: false, cancel: false, ctx, state,
    enqueue(task) { this.queue.push(task); },
    async sleepAtHome() { this.slept = { job: this.job, busy: this.busy }; },
    ...overrides };
}

test("the evening's work is kept and queued again, in order", () => {
  const one = npc({ running: true, current: { type: "farm" }, queue: [
    { type: "craft", text: "a door" }, { type: "agenda", agenda: true },
    { type: "topath" }] });
  one.goToBed();
  assert.equal(one.cancel, true);
  assert.deepEqual(one.queue, [{ type: "sleep" }]);
  // it did not get to sleep and is sent again: nothing is lost
  Object.assign(one, { queue: [], current: { type: "sleep" } });
  one.goToBed();
  // more came up in the same night
  Object.assign(one, { queue: [], current: { type: "mine" } });
  one.goToBed();
  one.queue = [];
  assert.equal(one.resumeWork(), 3);
  assert.deepEqual(one.queue, [{ type: "farm" },
    { type: "craft", text: "a door" }, { type: "mine" }]);
  const { saves } = one.ctx;
  assert.equal(one.resumeWork(), 0, "only once");
  assert.equal(one.ctx.saves, saves);
  assert.equal(npc().resumeWork(), 0, "no night yet");
});

test("an idle NPC only goes to bed", () => {
  const one = npc();
  one.goToBed();
  assert.equal(one.cancel, false);
  assert.deepEqual(one.queue, [{ type: "sleep" }]);
  assert.deepEqual(one.state, {});
});

test("a building waits for its NPC to sleep", async () => {
  const job = { label: "a barn" }, busy = { label: "building" };
  const one = npc({ building: true, running: true, job, busy,
    current: { type: "build" } });
  assert.equal(await one.nightRest(), false, "not bedtime yet");
  one.goToBed();
  assert.equal(one.cancel, false);
  assert.deepEqual(one.queue, []);
  assert.equal(await one.nightRest(), true);
  assert.deepEqual(one.slept, { job: null, busy: { label: "sleeping" } });
  assert.deepEqual([one.job, one.busy, one.bedtime], [job, busy, false]);
  assert.equal(await one.nightRest(), false, "once a night");
});

test("a request that wakes a builder is done, then the building goes on",
  async () => {
    const build = { type: "build" }, busy = { label: "building" };
    const farm = { type: "farm" }, done = [];
    const come = { type: "come", player: "Abe" };
    const later = { type: "farm", player: "Abe" };
    const one = npc({ building: true, bedtime: true, current: build, busy,
      queue: [later],
      async sleepAtHome() {
        this.cancel = true;
        this.queue.push(farm, { type: "bad", player: "Abe" }, come);
      },
      async runTask(task) {
        done.push([task.type, this.cancel]);
        this.current = task;
        this.busy = null;
        if (task.type === "bad") throw new Error("no way");
      } });
    assert.equal(await one.nightRest(), true);
    assert.deepEqual(done, [["bad", false], ["come", false]]);
    assert.deepEqual(one.queue, [later, farm],
      "what was asked before, or by no player, waits for the building");
    assert.deepEqual([one.current, one.busy, one.building, one.cancel],
      [build, busy, true, false]);
  });

test("a request that builds is no bedtime, a long one ends in bed again",
  async () => {
    const did = [];
    const one = npc({ building: true, bedtime: true,
      async sleepAtHome() {
        did.push(`sleeps ${this.busy.label}`);
        // on the way to bed it is told once more
        this.goToBed();
        if (did.length === 1) this.queue = [{ type: "build", player: "Abe" }];
      },
      async runTask() {
        this.busy = { label: "building" };
        did.push(`lays a block, slept: ${await this.nightRest()}`);
        this.goToBed();
      } });
    assert.equal(await one.nightRest(), true);
    assert.deepEqual(did, ["sleeps sleeping", "lays a block, slept: false",
      "sleeps sleeping"]);
    assert.equal(one.bedtime, false);
  });

test("a stop ends the building, in bed or during a request", async () => {
  const slept = npc({ building: true, bedtime: true,
    async sleepAtHome() { this.cancel = true; this.queue = []; } });
  await slept.nightRest();
  assert.equal(slept.cancel, true);
  const asked = npc({ building: true, bedtime: true,
    nights: 0, async sleepAtHome() {
      if (this.nights++) return;
      this.queue = [{ type: "come", player: "Abe" }];
    },
    // sent to bed again, then stopped
    async runTask() { this.goToBed(); this.cancel = true; } });
  await asked.nightRest();
  assert.deepEqual([asked.cancel, asked.nights, asked.bedtime],
    [true, 1, false]);
});

test("a stopped builder does not go to bed first", async () => {
  const one = npc({ building: true, bedtime: true, cancel: true });
  assert.equal(await one.nightRest(), false);
  assert.equal(one.slept, undefined);
});

test("a night without a bed does not stop the building", async () => {
  const job = { label: "a barn" };
  const one = npc({ building: true, bedtime: true, job,
    async sleepAtHome() { throw new Error("no way"); } });
  assert.equal(await one.nightRest(), true);
  assert.equal(one.job, job);
  assert.equal(one.bedtime, false, "not again at the next block");
});
