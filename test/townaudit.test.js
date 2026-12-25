// The audit of the villagers and iron golems, and who frees them.
const test = require("node:test"), assert = require("node:assert/strict");
let answer = "", asked = 0;
const core = { log: () => {}, readJSON: (file, none) => none, writeJSON() {},
  sleep: async () => {}, rcon: async (command) => world.rcon(command),
  chatLLM: async () => { asked++; return answer; } };
require.cache[require.resolve("../lib/core")] = { loaded: true,
  exports: core };
const { TownAudit } = require("../lib/townaudit");
const { TownContext, setGlobalContext } = require("../lib/context");
const { Villagers } = require("../lib/villagers");
const { methods, EXTRA } = require("../lib/npc");
const MINUTE = 60000, GOLEM = "00000000-0000-0000-0000-000000000007";
let world;

// Returns the audit of a town: at: { uuid: [x, y, z] }, seated: UUIDs in a
// boat, health of the golem GOLEM, humans: UUIDs with a player near.
function town({ at, seated = [], health = 100, humans = [], jobSite }) {
  world = { at, seated, sent: [], repaired: 0, recruited: [], back: [],
    rcon: async (command) => {
      const [uuid] = Object.keys(at).filter((id) => command.includes(id));
      if (/ Pos$/.test(command)) {
        return at[uuid] ? `data: [${at[uuid].map((n) => `${n}d`).join(", ")}]`
          : "No entity was found";
      }
      if (/on vehicle/.test(command)) {
        return seated.includes(uuid) ? "Test passed" : "Test failed";
      }
      if (/Health$/.test(command)) return `data: ${health}.0f`;
      if (/iron_golem/.test(command)) {
        return at[GOLEM] ? "data: [I; 0, 0, 0, 7]" : "";
      }
      world.sent.push(command);
      return "";
    } };
  const state = {}, work = [];
  const context = new TownContext({ state, saveState() {},
    behaviors: { advice: { from: "Glimmer" } },
    insideCity: (x) => Math.abs(x) < 500,
    carts: { humanNear: async (uuid) => humans.includes(uuid) },
    villagers: { list: () => ["ann", "bob"].filter((id) => id in at)
      .map((uuid) => ({ uuid, name: uuid, jobSite })),
    takeBack: async (uuid) => {
      world.back.push(uuid);
      return world.isFull ? null : "at work";
    } },
    golems: { heal: async () => { world.repaired++; return health < 70; },
      recruit: async (uuid) => {
        world.recruited.push(uuid);
        return world.isFull ? null : "on guard";
      } },
    team: { online: () => world.npcs,
      get: () => ({ name: "Glimmer", cfg: { llm: {} } }),
      addWork: (entry) => work.push(entry) } });
  const audit = new TownAudit(context, { rcon: world.rcon });
  context.register("townAudit", audit);
  setGlobalContext(context);
  return { audit, state, work };
}
const reasons = (found) => found.map(({ name, why }) => [name, why]);

test("a villager in a boat is found, unless a player is with it",
  async () => {
    const at = { ann: [1, 62, 1], bob: [2, 62, 2] };
    const { audit } = town({ at, seated: ["ann", "bob"], humans: ["bob"] });
    assert.deepEqual(reasons(await audit.findings()),
      [["ann", "sits in a boat or minecart"]]);
  });

test("whoever is outside the city, unloaded or with a player stays",
  async () => {
    const { audit } = town({ at: { ann: [600, 62, 1], bob: null },
      seated: ["ann", "bob"] });
    assert.deepEqual(await audit.findings(), []);
    for (const uuid of ["ann", "bob"]) {
      assert.equal(await audit.free({ uuid }), null);
    }
    const met = town({ at: { ann: [1, 62, 1] }, humans: ["ann"] });
    assert.equal(await met.audit.free({ uuid: "ann" }), null);
    assert.deepEqual(world.back, []);
  });

test("out of the boat is help too, with no place to go to", async () => {
  const at = { ann: [1, 62, 1], [GOLEM]: [1, 62, 1] };
  const { audit, state } = town({ at, seated: Object.keys(at) });
  world.isFull = true;
  const free = (uuid, kind) => audit.free({ uuid, kind, name: uuid });
  assert.equal(await free("ann", "villager"), "out of the boat or minecart");
  assert.equal(await free(GOLEM, "golem"), "out of the boat or minecart");
  assert.deepEqual(audit.often(1),
    ["ann (1 times today)", `${GOLEM} (1 times today)`]);
  world.seated.length = 0;
  assert.equal(await free("ann", "villager"), null);
  assert.equal(await free(GOLEM, "golem"), null);
  assert.equal(state.freed.length, 2);
});

test("a villager that does not move is found, but not at its work",
  async () => {
    const at = { ann: [1, 70, 1], bob: [20, 70, 1] };
    const { audit, state } = town({ at, jobSite: { x: 20, y: 70, z: 5 } });
    const look = (minute) => audit.look(minute * MINUTE);
    const find = async (minute) =>
      reasons(await audit.findings(minute * MINUTE));
    await look(0);
    await look(12);
    assert.deepEqual(await find(12), [], "seen twice only");
    await look(12);
    assert.deepEqual(await find(11.4), [], "not for long");
    assert.deepEqual(await find(12),
      [["ann", "has not moved for 12 minutes, away from its work"]]);
    at.ann = [1, 72, 1];
    assert.deepEqual(await find(13), [], "it moved, upstairs");
    await look(13);
    assert.deepEqual([state.lastSeen.ann.looks, state.lastSeen.bob.looks],
      [1, 4]);
    at.bob = null;   // not loaded
    await look(14);
    assert.deepEqual(Object.keys(state.lastSeen), ["ann"]);
  });

test("a villager without work may stand where it likes", async () => {
  const { audit } = town({ at: { ann: [1, 70, 1] } });
  for (const minute of [0, 10, 20]) await audit.look(minute * MINUTE);
  assert.deepEqual(await audit.findings(20 * MINUTE), []);
});

for (const [what, golem, why, recruited] of [
  ["hurt is repaired where it is", { at: [1, 70, 1], health: 69 },
    "is badly hurt (69 of 100)", 0],
  ["in a building becomes a guard", { at: [1, 76, 1] },
    "stands about in a building", 1],
  ["in a boat becomes a guard", { at: [1, 62, 1], seated: [GOLEM] },
    "sits in a boat or minecart", 1],
  ["in the street is fine", { at: [1, 75, 1], health: 70 }, null, 0],
  ["in the mansion is fine", { at: [-113, 90, 143] }, null, 0]]) {
  test(`a golem ${what}`, async () => {
    const { audit } = town({ ...golem, at: { [GOLEM]: golem.at } });
    const found = await audit.findings();
    assert.deepEqual(reasons(found), why ? [["iron golem 0000", why]] : []);
    for (const finding of found) assert.ok(await audit.free(finding));
    assert.deepEqual(world.sent,
      golem.seated ? [`ride ${GOLEM} dismount`] : []);
    assert.equal(world.recruited.length, recruited);
  });
}

test("a villager is taken out of the boat and back, and that is counted",
  async () => {
    const { audit, state } = town({ at: { ann: [1, 62, 1] },
      seated: ["ann"] });
    state.lastSeen = { ann: {} };
    const finding = { uuid: "ann", kind: "villager", name: "ann" };
    const day = 24 * 60 * MINUTE;
    assert.equal(await audit.free(finding, 0), "at work");
    assert.deepEqual([world.sent, world.back, state.lastSeen],
      [["ride ann dismount"], ["ann"], {}]);
    assert.equal(audit.times("ann", day - 1), 1);
    assert.equal(audit.times("bob", day - 1), 0);
    await audit.free(finding, day);
    assert.equal(state.freed.length, 1, "only the last day's");
  });

// Returns the mayor and the helpers at x 0 and x 100, with their jobs.
function staff() {
  const npc = (name, x, paid) => ({ ...methods, name, jobs: [], said: [],
    cfg: { paid, llm: {} }, bot: { entity: { position: { x, y: 70, z: 0 } } },
    enqueue(job) { this.jobs.push(job); },
    async say(text) { this.said.push(text); },
    async walkRoute({ x: to }) { this.walked = to; } });
  world.npcs = [npc("Gemini", 0, true), npc("Qwen", 0), npc("Mistral", 100)];
  return world.npcs;
}

test("the mayor sends whom its plan names, else the nearest", async () => {
  const { audit, work } = town({ at: { ann: [1, 62, 1], bob: [2, 62, 2] },
    seated: ["ann", "bob"] });
  const [mayor, qwen, mistral] = staff();
  answer = 'Sure: {"assign": {"1": "Mistral", "2": "Nobody"}, "say": "'
    + `${"Hi".repeat(150)}"}`;
  const report = await mayor.auditTown();
  assert.match(report, /^2 in trouble: Mistral helps ann, who sits.*Qwen/);
  assert.deepEqual([mistral, qwen].map(({ jobs }) =>
    jobs.map(({ type, finding }) => [type, finding.name])),
  [[["free", "ann"]], [["free", "bob"]]]);
  assert.deepEqual([mayor.said, audit.report, work.length],
    [["Hi".repeat(100)], report, 1]);
  answer = "no idea";
  await mayor.auditTown();
  assert.equal(qwen.jobs.length, 3, "without a plan the nearest goes");
});

test("one audit sends help to six at most, and counts the others",
  async () => {
    const { audit } = town({ at: {} });
    const [mayor, qwen] = staff();
    audit.findings = async () => Array(7).fill({ name: "ann", why: "sits",
      times: 0, at: { x: 1, y: 62, z: 1 } });
    answer = "{}";
    assert.match(await mayor.auditTown(), /^7 in trouble/);
    assert.equal(qwen.jobs.length, 6);
  });

test("without trouble or helpers nobody is asked for a plan", async () => {
  town({ at: { ann: [1, 70, 1] } });
  const [mayor] = staff();
  asked = 0;
  assert.match(await mayor.auditTown(), /is fine$/);
  town({ at: { ann: [1, 62, 1] }, seated: ["ann"] });
  world.npcs = [mayor];
  assert.match(await mayor.auditTown(), /nobody is free/);
  assert.equal(asked, 0);
});

test("who is freed again and again is named in the report", async () => {
  const { state } = town({ at: { ann: [1, 62, 1] } });
  const [mayor] = staff();
  const once = { uuid: "ann", name: "ann", at: Date.now() };
  state.freed = [once, once];
  assert.doesNotMatch(await mayor.auditTown(), /Again/);
  state.freed = [once, once, once];
  assert.match(await mayor.auditTown(),
    /fine\. Again and again: ann \(3 times today\)$/);
});

test("an NPC walks to whom it frees, unless that is far", async () => {
  const { work } = town({ at: { ann: [150, 62, 0], bob: [151, 62, 0] },
    seated: ["ann", "bob"] });
  const [, qwen] = staff();
  const free = (name) => EXTRA.free.call(qwen, { finding: { uuid: name, name,
    kind: "villager", why: "sits" } });
  assert.equal(await free("bob"), "bob sits: at work");
  assert.equal(qwen.walked, undefined);
  assert.equal(await free("ann"), "ann sits: at work");
  assert.equal(qwen.walked, 150);
  assert.equal(await free("eve"), "eve is gone");
  qwen.cancel = true;
  assert.equal(await free("ann"), "stopped");
  qwen.cancel = false;
  assert.deepEqual([world.back, work.map(({ status }) => status)],
    [["bob", "ann"], ["done", "done"]]);
});

test("help that fails is recorded as failed", async () => {
  const { audit, work } = town({ at: { ann: [1, 70, 1] },
    jobSite: { x: 20, y: 70, z: 5 } });
  for (const minute of [30, 20, 10]) {
    await audit.look(Date.now() - minute * MINUTE);
  }
  world.isFull = true;
  const [, qwen] = staff();
  assert.equal(await EXTRA.free.call(qwen, { finding: { uuid: "ann",
    name: "ann", kind: "villager", why: "stands" } }),
  "ann stands: could not be helped");
  assert.deepEqual(work.map(({ status }) => status), ["failed"]);
});

test("nobody is moved who needs no help any more", async () => {
  const at = { ann: [1, 62, 1], [GOLEM]: [1, 70, 1] };
  const { audit, work } = town({ at });
  const [, qwen] = staff();
  const free = (uuid, kind) => EXTRA.free.call(qwen,
    { finding: { uuid, kind, name: uuid, why: "sits" } });
  assert.equal(await free("ann", "villager"), "ann is fine again");
  assert.match(await free(GOLEM, "golem"), /is fine again$/);
  assert.equal(await audit.trouble({ uuid: "eve", kind: "villager" }, {}),
    null);
  qwen.walkRoute = async () => { at.ann = null; };
  world.seated.push("ann");
  assert.equal(await free("ann", "villager"), "ann is fine again");
  assert.deepEqual([world.back, world.repaired, work], [[], 0, []]);
  world.seated.push(GOLEM);
  assert.match(await free(GOLEM, "golem"), /on guard/);
});

test("a villager goes to its workstation, or else to its bed", async () => {
  town({ at: {} });
  const villagers = new Villagers(() => ({}));
  villagers.standSpot = async ({ x, y, z }) =>
    (x === 9 ? null : { x: x + 1, y, z });
  villagers.reg.villagers = {
    ann: { jobSite: { x: 1, y: 2, z: 3 }, profession: "mason" },
    bob: { assignedBed: { x: 5, y: 6, z: 7 } },
    cat: { jobSite: { x: 9, y: 9, z: 9 } } };
  assert.equal(await villagers.takeBack("ann"), "back at its work as mason");
  assert.match(world.sent[1], /^data modify entity ann .*job_site.*I;1,2,3/);
  assert.equal(await villagers.takeBack("bob"), "back at its bed");
  assert.equal(await villagers.takeBack("cat"), null, "no free spot");
  assert.equal(await villagers.takeBack("dan"), null, "not known");
  assert.deepEqual(world.sent.filter((line) => line.startsWith("tp")),
    ["tp ann 2.5 2 3.5", "tp bob 6.5 6 7.5"]);
});
