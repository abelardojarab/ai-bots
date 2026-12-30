const test = require("node:test");
const assert = require("node:assert/strict");
const gates = require("../lib/gates");
const { TownContext, setGlobalContext } = require("../lib/context");
const { movementMethods } = require("../lib/npc/movement");
const { EXTRA } = require("../lib/npc/actions");
const configured = require("../config/behaviors.json").gates;

const NORTH = { name: "north gate", key: "north", axis: "z",
  bulb: [-44, 69, -9],
  buttons: [[-44, 69, -10], [-44, 69, -8]],
  opening: [[-37, 69, -9], [-36, 69, -9]] };

// A gate in a world of its own: byHand says whether the NPC's press works
// it, else only the server's does.
function world({ open = false, byHand = true } = {}) {
  const calls = [];
  const state = { open };
  const io = { sleep: async () => {}, rcon: async (command) => {
    if (/^execute if block/.test(command)) {
      return state.open ? "Test passed" : "Test failed";
    }
    calls.push(command);
    if (/powered=true/.test(command)) state.open = !state.open;
    return "";
  } };
  const npc = { bot: { entity: { position: { x: -40, y: 69, z: -3 } } },
    tryGoto: async () => { calls.push("walk"); throw Error("blocked"); },
    pressButton: async (...button) => {
      calls.push(`press ${button.join(" ")}`);
      if (byHand) state.open = !state.open;
    } };
  return { calls, state, io, npc };
}

test("an NPC opens a shut gate, and shuts an open one, with the button on "
  + "its side", async () => {
  for (const open of [true, false]) {
    const { calls, state, io, npc } = world({ open: !open });
    assert.equal(await gates.setGate(npc, NORTH, open, io), true);
    assert.equal(state.open, open);
    assert.deepEqual(calls, ["walk", "press -44 69 -8"]);
  }
});

test("a gate that is already right is not touched", async () => {
  const { calls, io, npc } = world({ open: true });
  assert.equal(await gates.setGate(npc, NORTH, true, io), false);
  assert.deepEqual(calls, []);
});

test("when the press does nothing the server presses the button, facing "
  + "off the wall, and lets it go", async () => {
  const [, east] = configured;
  for (const [gate, position, button] of [
    [NORTH, { x: -40, y: 69, z: -3 }, "-44 69 -8 south"],
    [NORTH, { x: -40, y: 69, z: -20 }, "-44 69 -10 north"],
    [east, { x: 60, y: 69, z: 26 }, "46 69 19 east"],
    [east, { x: 30, y: 69, z: 26 }, "44 69 19 west"]]) {
    const { calls, state, io, npc } = world({ byHand: false });
    npc.bot.entity.position = position;
    await gates.setGate(npc, gate, true, io);
    assert.equal(state.open, true);
    const facing = button.split(" ").at(-1);
    assert.deepEqual(calls.slice(2), ["true", "false"].map((powered) =>
      `setblock ${button.replace(` ${facing}`, "")} minecraft:stone_button`
      + `[face=wall,facing=${facing},powered=${powered}]`));
  }
});

test("two NPCs at once open a gate one time", async () => {
  const { state, io, npc } = world();
  await Promise.all([1, 2].map(() => gates.setGate(npc, NORTH, true, io)));
  assert.equal(state.open, true);
});

test("a gate is a doorway at its cell nearest to the NPC, facing the way "
  + "through", () => {
  const west = configured.find(({ key }) => key === "west");
  assert.deepEqual(gates.asDoor(west, { x: -140, z: 160 }),
    { x: -152, y: 69, z: 146, facing: "east" });
  assert.deepEqual(gates.asDoor(NORTH, { x: -60, z: 0 }),
    { x: -37, y: 69, z: -9, facing: "north" });
});

test("in the middle of the wall the first button is taken", () => {
  assert.equal(gates.buttonBeside(NORTH, { x: -40, z: -8.5 }),
    NORTH.buttons[0]);
});

test("a gate is in use when anyone else is near it", async () => {
  for (const [reply, used] of [["Test passed", true], ["Test failed", false]]) {
    const sent = [];
    assert.equal(await gates.inUse(NORTH, "Qwen", { rcon: async (command) => {
      sent.push(command);
      return reply;
    } }), used);
    assert.deepEqual(sent, ["execute positioned -37 69 -9 if entity "
      + "@a[distance=..5,name=!Qwen]"]);
  }
});

// Has an NPC do "ACTION: gate text"; moved is whether the gate was not so
// already. Returns where it walked, what it set and what it said.
async function ask(text, moved = true, known = configured, cancel = false) {
  setGlobalContext(new TownContext({ behaviors: { gates: known } }));
  const did = [], { setGate } = gates;
  gates.setGate = async (_, gate, open) => {
    did.push(gate.key, open);
    return moved;
  };
  const npc = { cancel, bot: { entity: { position: { x: 0, y: 69, z: 0 } } },
    walkRoute: async ({ x, z }) => did.push(`${x} ${z}`),
    say: async (line) => did.push(line) };
  try { await EXTRA.gate.call(npc, { text }); } finally {
    gates.setGate = setGate;
    setGlobalContext(null);
  }
  return did;
}

test("ACTION: gate works the gate that is named by a whole word", async () => {
  assert.deepEqual(await ask("open the East gate"),
    ["44.5 19.5", "east", true, "The east gate is now open."]);
  assert.deepEqual(await ask("shut west", false),
    ["-150.5 138.5", "west", false, "The west gate is already shut."]);
  assert.deepEqual(await ask("Close north"),
    ["-43.5 -7.5", "north", false, "The north gate is now shut."]);
  assert.deepEqual(await ask("open the north gate to enclose the closet"),
    ["-43.5 -7.5", "north", true, "The north gate is now open."]);
  for (const text of ["open the least used", "open the eastern"]) {
    assert.deepEqual(await ask(text),
      ["Which gate? We have the north gate, east gate, west gate, "
        + "far west gate."]);
  }
});

test("ACTION: gate stops when cancelled on the way, and asks when no gate "
  + "is known", async () => {
  assert.deepEqual(await ask("open north", true, configured, true),
    ["-43.5 -7.5"]);
  assert.deepEqual(await ask("open north", true, null),
    ["Which gate? We have the ."]);
});

test("a button is pressed by hand; anything else is left alone, and an "
  + "error is not thrown", async () => {
  const pressed = [];
  const press = (name, fail) => movementMethods.pressButton.call({
    name: "Qwen", bot: {
      blockAt: (spot) => (String(spot) === "(1, 2, 3)" && name
        ? { name } : null),
      activateBlock: async (block) => {
        pressed.push(block.name);
        if (fail) throw new Error("too far");
      } } }, 1, 2, 3);
  await press("stone_button");
  await press("stone_button", true);
  await press("stone");
  await press(null);
  assert.deepEqual(pressed, ["stone_button", "stone_button"]);
});

// named() with synthetic gates: the longest match wins, by key or by
// name, regardless of list order; word boundaries keep "northwest"
// from naming the west gate.
const WEST = { name: "west gate", key: "west" };
const FAR_WEST = { name: "far west gate", key: "farwest" };
const SHORT_KEY = { name: "far west gate", key: "fw" };
test("named() takes the longest match, by key or by name", () => {
  for (const known of [[WEST, FAR_WEST], [FAR_WEST, WEST]]) {
    assert.equal(gates.named(known, "open the far west"), FAR_WEST);
    assert.equal(gates.named(known, "open the farwest gate"), FAR_WEST);
    assert.equal(gates.named(known, "open the far west gate"), FAR_WEST);
    assert.equal(gates.named(known, "open the west gate"), WEST);
    assert.equal(gates.named(known, "shut west"), WEST);
    assert.equal(gates.named(known, "Open the Far West Gate"), FAR_WEST);
  }
  // the gate whose both patterns match beats a middle-length rival
  assert.equal(gates.named([WEST, SHORT_KEY], "fw, the far west gate"),
    SHORT_KEY);
  assert.equal(gates.named([WEST, FAR_WEST], "open the northwest gate"),
    undefined);
  assert.equal(gates.named([WEST, FAR_WEST], "open the far western gate"),
    undefined);
  assert.equal(gates.named([WEST, FAR_WEST], "open the least used"),
    undefined);
  assert.equal(gates.named([], "open the west gate"), undefined);
  assert.equal(gates.named([WEST], ""), undefined);
});

test("a survey's shut gate becomes walkable; cells off the grid are left",
  () => {
    const grid = () => ({ x1: 1, x2: 2, z1: 1, z2: 2, w: 2,
      y: [0, 0, 0, 0], cost: [0, 0, 0, 0] });
    const marked = (x, z) => {
      const one = grid();
      gates.markOnGrid(one, [{ opening: [[x, 69, z]] }]);
      return Object.keys(one.y).filter((cell) => one.y[cell] === 69
        && one.cost[cell] === 1);
    };
    assert.deepEqual(marked(2, 1), ["1"]);
    assert.deepEqual(marked(1, 2), ["2"]);
    for (const [x, z] of [[0, 2], [3, 1], [2, 0], [1, 3]]) {
      assert.deepEqual(marked(x, z), [], `${x} ${z}`);
    }
    gates.markOnGrid(grid(), undefined);
  });

test("marking tells whether any cell changed, in height or in cost", () => {
  const mark = (y, cost) => gates.markOnGrid(
    { x1: 1, x2: 2, z1: 1, z2: 1, w: 2, y, cost },
    [{ opening: [[1, 69, 1], [2, 69, 1]] }]);
  assert.equal(mark([69, 69], [1, 1]), false);
  assert.equal(mark([74, 69], [1, 1]), true);
  assert.equal(mark([69, 69], [0, 1]), true);
  assert.equal(mark([69, 69], [1, 0]), true);
});

test("each configured gate has a button on both sides, beside its bulb",
  () => {
    assert.equal(configured.length, 4);
    for (const gate of configured) {
      const along = gate.axis === "z" ? 2 : 0;
      const [out, inside] = gate.buttons.map((button) =>
        button[along] - gate.bulb[along]);
      assert.equal(out * inside, -1, gate.name);
      for (const button of gate.buttons) {
        const [x, , z] = button;
        assert.equal(gates.buttonBeside(gate, { x: x + 0.5, z: z + 0.5 }),
          button);
      }
    }
  });

// Each configured gate resolves by its key alone and by its full name:
// a shared, shadowed, or unmatched key or name leaves ACTION: gate
// guessing. It does not check in-world coordinates (only verifiable
// in-world, beyond the button/bulb check above) or mainPlaces parity
// (mainPlaces also lists non-gate places and unconfigured gates).
// At head: 4 configured gates, 0 violations.
test("each configured gate resolves by its key and by its name", () => {
  assert.ok(configured.length > 0);
  for (const gate of configured) {
    assert.equal(gates.named(configured, `open ${gate.key}`), gate,
      `${gate.name}: key "${gate.key}" did not resolve uniquely; `
        + "give each gate in config/behaviors.json a distinct key");
    assert.equal(gates.named(configured, `open the ${gate.name}`), gate,
      `${gate.name}: name "${gate.name}" did not resolve uniquely; `
        + "ensure no other gate shadows it in config/behaviors.json");
  }
});

// Walks an NPC at from toward target past the north gate; returns what it
// did there.
async function pass(from, target, behaviors = { gates: [NORTH] }) {
  setGlobalContext(new TownContext({ behaviors }));
  const steps = [];
  const npc = { ...movementMethods, name: "Qwen", cancel: target.cancel,
    bot: { entity: { position: from } },
    passDoor: async ({ x, z, facing }) => steps.push([x, z, facing]) };
  const { setGate, inUse } = gates;
  gates.setGate = async (_, gate, open) => steps.push(open);
  gates.inUse = async () => target.busy ?? false;
  try { await npc.passGates(target); } finally {
    Object.assign(gates, { setGate, inUse });
    setGlobalContext(null);
  }
  return steps;
}

test("an NPC opens a gate on its way, walks through and shuts it, unless "
  + "someone is there; none once cancelled, off its way "
  + "or unknown", async () => {
  const inside = { x: -36.5, y: 69, z: -4 }, out = { x: -37, y: 67, z: -20 };
  assert.deepEqual(await pass(inside, out), [true, [-37, -9, "north"], false]);
  assert.deepEqual(await pass(inside, { ...out, busy: true }),
    [true, [-37, -9, "north"]]);
  assert.deepEqual(await pass(inside, { ...out, cancel: true }), []);
  // gates that are not on the way, or not configured
  assert.deepEqual(await pass(inside, { x: -37, y: 69, z: 20 }), []);
  assert.deepEqual(await pass({ ...inside, y: 80 }, out), []);
  assert.deepEqual(await pass(inside, out, {}), []);
});
