// Bedtime: the work an NPC had to leave at night goes on in the morning.
// A building waits in place: the build loop calls nightRest() and lays
// the next block after it. Any other job is kept in state.overnight and
// queued again by resumeWork(), also after a restart, but not the
// scheduler's rounds.
const { log } = require("../core");
const { getContext } = require("../context");

// left out: what belongs to the hour (agenda) or is no work
const NO_WORK = new Set(["sleep", "topath", "stop", "patrol", "social"]);
// rounds that the scheduler sends somebody on again when they are due
const ROUNDS = new Set(["penpatrol", "farm", "garden", "animals",
  "maintenance", "kitchen", "villagers"]);
const worthKeeping = (task) => task && !task.agenda
  && !NO_WORK.has(task.type) && !(task.duty && ROUNDS.has(task.type));

const nightRestMethods = {
  // Sends the NPC to bed. One that builds goes at its next block: a task
  // sets building when it starts to lay blocks, and runQueue() clears it.
  goToBed() {
    if (this.building) { this.bedtime = true; return; }
    const { state, saveState } = getContext(this);
    const left = [this.current, ...this.queue].filter(worthKeeping);
    if (left.length) {
      const kept = (state.overnight ??= {});
      kept[this.name] = [...(kept[this.name] ?? []), ...left];
      saveState();
      log(this.name, `goes to bed, tomorrow: ${
        left.map((task) => task.type).join(", ")}`);
    }
    if (this.running) { this.cancel = true; this.queue = []; }
    this.enqueue({ type: "sleep" });
  },

  // Queues the work of the evening again. Returns how many jobs.
  resumeWork() {
    const { state, saveState } = getContext(this);
    const left = state.overnight?.[this.name] ?? [];
    if (!left.length) return 0;
    delete state.overnight[this.name];
    saveState();
    log(this.name, `back to yesterday's work: ${
      left.map((task) => task.type).join(", ")}`);
    for (const task of left) this.enqueue(task);
    return left.length;
  },

  // Sleeps in the middle of a building when it is bedtime, and does the
  // requests that wake it. Returns whether it did: the NPC then has to walk
  // back to the site. "stop" leaves cancel set, which ends the building.
  async nightRest() {
    if (!this.bedtime || this.cancel) return false;
    const { job, busy, current } = this;
    log(this.name, "sleeps, the building goes on tomorrow");
    try {
      // again when a request took so long that it was sent to bed once more
      while (this.bedtime && !this.cancel) {
        const before = new Set(this.queue);
        // a bed made on the way is no part of the building
        this.job = null;
        this.busy = { label: "sleeping" };
        await this.sleepAtHome();
        // a request may build too, and must not find it bedtime
        this.bedtime = false;
        await this.wakingRequests(before);
      }
    } catch (error) {
      log(this.name, "night rest failed:", error.message);
    } finally {
      Object.assign(this, { job, busy, current, bedtime: false });
    }
    return true;
  },

  // Does what players asked for while the NPC slept in the middle of a
  // building; other jobs, and those queued before (a Set), stay in the
  // queue. "stop" ends it. building stays set: the scheduler must not
  // cancel a long request, and the building with it, to send the NPC to bed.
  async wakingRequests(before) {
    const asked = (task) => task.player && !before.has(task);
    while (this.queue.some(asked)) {
      const task = this.queue.find(asked);
      this.queue = this.queue.filter((other) => other !== task);
      this.cancel = false;
      try {
        await this.runTask(task);
      } catch (error) {
        log(this.name, `task ${task.type} failed:`, error.message);
      }
    }
  },
};

module.exports = { nightRestMethods };
