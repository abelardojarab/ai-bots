// The night: work that it interrupts goes on in the morning.
const test = require("node:test"), assert = require("node:assert/strict");
const { nightRestMethods } = require("../lib/npc/nightrest");
const { getGlobalContext, setGlobalContext } = require("../lib/context");
const { penPatrol } = require("../lib/npc/activities").activitiesMethods;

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

test("a round of the scheduler is not kept, what else it gave and what a "
  + "player asked for is", () => {
  const penpatrol = { type: "penpatrol" };
  const check = { type: "todocheck", item: 7, duty: true };
  const one = npc({ running: true, current: { ...penpatrol, duty: true },
    queue: [{ type: "farm", duty: true }, penpatrol, check] });
  one.goToBed();
  one.queue = [];
  assert.equal(one.resumeWork(), 2);
  assert.deepEqual(one.queue, [penpatrol, check]);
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

test("a pen patrol that is called away goes and tells no further",
  async (context) => {
    const before = getGlobalContext();
    context.after(() => setGlobalContext(before));
    const did = [], note = (what) => async () => { did.push(what); };
    setGlobalContext({ team: { addWork: () => did.push("work") } });
    const one = npc({ penPatrol, allPens: () => [{ x: 1 }, { x: 9 }],
      say: note("say"), walkRoute: note("walk"), huntEscapees: note("hunt") });
    assert.match(await one.penPatrol(), /every pen is secure/);
    for (const step of ["huntEscapees", "walkRoute"]) {
      one.cancel = false;
      one[step] = async () => { did.push("call"); one.cancel = true; };
      assert.equal(await one.penPatrol(), "stopped");
    }
    assert.deepEqual(did, ["walk", "hunt", "walk", "hunt", "say", "work",
      "walk", "call", "call"]);
  });
