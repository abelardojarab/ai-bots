// Villagers.allUuids() and check() against a stub server whose replies,
// like RCON's, are cut at one 4096-byte packet: lib/core.js needs the
// live secrets, so a stub takes its place in the module cache.
const test = require("node:test");
const assert = require("node:assert/strict");

let villagers = [];  // { name, ints, tags } on the stub server
let broken = null;   // a command pattern, or a test of a command, the stub
                     // answers with null
let odd = null;      // [pattern, reply]: a command answered unexpectedly
let short = false;   // the UUID read leaves out one villager
const sent = [];
const pick = (selector) => villagers.filter((one) =>
  (selector.match(/tag=!?\w+/g) ?? []).every((each) => {
    const [, not, tag] = each.match(/tag=(!?)(\w+)/);
    return one.tags.has(tag) !== !!not;
  })).slice(0, Number(selector.match(/limit=(\d+)/)?.[1] ?? Infinity));
require.cache[require.resolve("../lib/core")] = { exports: {
  log: () => {}, readJSON: (_, fallback) => fallback, writeJSON: () => {},
  rcon: async (command) => {
    sent.push(command);
    await new Promise((resolve) => setImmediate(resolve));
    if (broken && (broken.test?.(command) ?? broken(command))) return null;
    if (odd?.[0].test(command)) return odd[1];
    const tag = command.match(/^tag @e\[(.*)\] (add|remove) (\w+)$/);
    if (tag) {
      const [, selector, how, name] = tag;
      const hit = pick(selector);
      if (!hit.length) return "No entity was found";
      if (how === "remove") {
        for (const one of hit) one.tags.delete(name);
        return `Removed tag '${name}' from many`;
      }
      // as in the game, only the entities that gain the tag count
      const gained = hit.filter((one) => !one.tags.has(name));
      for (const one of gained) one.tags.add(name);
      if (!gained.length) return "Nothing changed. Target either already "
        + "has the tag or has too many tags";
      return gained.length === 1 ? `Added tag '${name}' to ${gained[0].name}`
        : `Added tag '${name}' to ${gained.length} entities`;
    }
    const read = command
      .match(/^execute as @e\[(.*)\] run data get entity @s UUID$/);
    if (read) {
      const found = pick(read[1]).slice(short ? 1 : 0);
      return found.map((one) => `${one.name} has the following entity `
        + `data: [I; ${one.ints.join(", ")}]`).join("").slice(0, 4096);
    }
    return "";
  },
} };
const { Villagers } = require("../lib/villagers");

// Makes count stub villagers with names and UUIDs of a real one's length,
// carrying the tags in stale, resets the stub and returns a registry.
function town(count, stale = []) {
  villagers = Array.from({ length: count }, (_, i) => ({
    name: `Villager${String(i).padStart(3, "0")}`,
    ints: [-1234567890, 1234567890, -1234567890, 1000000000 + i],
    tags: new Set(stale) }));
  broken = null;
  odd = null;
  short = false;
  sent.length = 0;
  return new Villagers(() => ({}));
}
const adds = () => sent.filter((each) => each.endsWith("add vc_batch"));
const untagged = () => villagers.every((one) => !one.tags.size);

test("every villager is counted, past one packet, and no tag stays; "
  + "none found reads no UUID", async () => {
  for (const count of [0, 1, 30, 31, 45, 61, 100]) {
    const uuids = await town(count).allUuids();
    assert.equal(uuids.length, count, String(count));
    assert.equal(new Set(uuids).size, count);
    assert.ok(untagged());
    // a batch short of 30 is the last one asked for
    assert.equal(adds().length, Math.floor(count / 30) + 1, String(count));
  }
  await town(0).allUuids();
  assert.deepEqual(sent.filter((each) => each.endsWith("UUID")), []);
});

test("a lone villager named like a count is counted once", async () => {
  const registry = town(1);
  villagers[0].name = "7 entities strong";
  assert.equal((await registry.allUuids())?.length, 1);
});

test("tags a cut-short census left are cleared first", async () => {
  for (const stale of [["vc_counted"], ["vc_batch"]]) {
    const uuids = await town(40, stale).allUuids();
    assert.equal(uuids?.length, 40, stale[0]);
    assert.ok(untagged());
  }
});

test("a failed command, an unexpected reply or a short batch fails the "
  + "census and leaves no tag", async () => {
  for (const pattern of [/remove vc_counted$/, / remove vc_batch$/,
    /add vc_batch$/, /UUID$/, /add vc_counted$/]) {
    const registry = town(40);
    broken = pattern;
    assert.equal(await registry.allUuids(), null, String(pattern));
    assert.ok(untagged(), String(pattern));
  }
  for (const [pattern, reply] of [[/add vc_batch$/, ""],
    [/add vc_batch$/, "Nothing changed"],
    [/add vc_counted$/, "Added tag 'vc_counted' to 2 entities"],
    [/add vc_counted$/, "Added tag 'vc_counted' to 31 entities"],
    [/remove vc_counted$/, ""], [/ remove vc_batch$/, "Unknown"]]) {
    const registry = town(40);
    odd = [pattern, reply];
    assert.equal(await registry.allUuids(), null, reply);
    assert.ok(untagged(), reply);
  }
  // an unread reply is not taken for one villager
  const lone = town(1);
  broken = /add vc_counted$/;
  assert.equal(await lone.allUuids(), null);
  assert.ok(untagged());
  // the second "remove vc_batch" is the first batch's untag: the second
  // batch then reads long
  let untags = 0;
  const registry = town(40);
  broken = (command) => / remove vc_batch$/.test(command) && ++untags === 2;
  assert.equal(await registry.allUuids(), null);
  assert.ok(untagged());
  town(40);
  short = true;
  assert.equal(await registry.allUuids(), null);
  assert.ok(untagged());
});

test("a census asked for while one runs gets that one's answer",
  async () => {
    const registry = town(61);
    const [one, other] = await Promise.all([registry.allUuids(),
      new Villagers(() => ({})).allUuids()]);
    assert.equal(one.length, 61);
    assert.equal(other, one);
    assert.equal(adds().length, 3);
    assert.equal((await registry.allUuids()).length, 61);
  });

test("a failed census checks nobody", async () => {
  const registry = town(3);
  registry.reg.villagers.u1 = { uuid: "u1", name: "Ida", status: "ok" };
  broken = /UUID$/;
  const report = await registry.check("test", "day");
  assert.equal(registry.reg.villagers.u1.status, "ok");
  assert.equal(report.gone, 0);
  assert.equal(report.problems.length, 1);
  assert.match(report.problems[0], /census failed/);
});
