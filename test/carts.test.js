const test = require("node:test");
const assert = require("node:assert/strict");
const { Carts, pushDirection } = require("../lib/carts");

// a station on a track along z (its stop rails share x) at x 0, z 40,
// and one on a track along x at x 40, z 0
const NORTH = { dispenser: [0, 64, 40], stop: [[0, 64, 39], [0, 64, 41]] };
const EAST = { dispenser: [40, 64, 0], stop: [[39, 64, 0], [41, 64, 0]] };
const at = (x, z) => ({ x, y: 64.06, z });

test("a straight rail sets the axis, the stop the way", () => {
  // the stop is farther off on the other axis: only the rail says which
  assert.deepEqual(pushDirection({ pos: at(38, 30), shape: "east_west",
    stop: EAST, turn: 1 }), { axis: "x", sign: 1 });
  assert.deepEqual(pushDirection({ pos: at(30, 38), shape: "north_south",
    stop: NORTH, turn: 1 }), { axis: "z", sign: 1 });
});

test("a sloped rail sets the axis too", () => {
  assert.deepEqual(pushDirection({ pos: at(38, 30),
    shape: "ascending_west", stop: EAST, turn: -1 }), { axis: "x",
    sign: -1 });
  assert.deepEqual(pushDirection({ pos: at(38, 30),
    shape: "ascending_east", stop: EAST, turn: 1 }), { axis: "x",
    sign: 1 });
  assert.deepEqual(pushDirection({ pos: at(30, 38),
    shape: "ascending_north", stop: NORTH, turn: 1 }), { axis: "z",
    sign: 1 });
  assert.deepEqual(pushDirection({ pos: at(30, 38),
    shape: "ascending_south", stop: NORTH, turn: 1 }), { axis: "z",
    sign: 1 });
});

test("the rail's shape wins over the station's track", () => {
  assert.deepEqual(pushDirection({ pos: at(2, 38), shape: "east_west",
    station: NORTH, stop: EAST, turn: 1 }), { axis: "x", sign: 1 });
});

test("at a station with no rail found, the station's track is used", () => {
  assert.deepEqual(pushDirection({ pos: at(1, 38), shape: "",
    station: NORTH, stop: EAST, turn: 1 }), { axis: "z", sign: -1 });
  assert.deepEqual(pushDirection({ pos: at(38, 1), shape: "",
    station: EAST, stop: NORTH, turn: 1 }), { axis: "x", sign: -1 });
});

test("on a curve the stop's farther axis is used", () => {
  assert.deepEqual(pushDirection({ pos: at(10, 35), shape: "north_east",
    stop: EAST, turn: 1 }), { axis: "z", sign: -1 });
  assert.deepEqual(pushDirection({ pos: at(10, 35), shape: "",
    stop: NORTH, turn: 1 }), { axis: "x", sign: -1 });
});

test("a stop straight ahead on the axis still gets a way", () => {
  assert.deepEqual(pushDirection({ pos: at(40, 20), shape: "north_south",
    stop: { ...EAST, dispenser: [40, 64, 20] }, turn: 1 }),
  { axis: "z", sign: 1 });
});

// a Carts whose server commands are recorded; answer(command) gives the
// reply, and a block lookup that finds a button at the station's button
function carts(answer = () => "", button = {
  name: "stone_button",
  getProperties: () => ({ face: "floor", facing: "north", powered: false }),
}) {
  const sent = [];
  const io = {
    rcon: async (command) => {
      sent.push(command);
      return answer(command);
    },
    sleep: async () => {},
  };
  const deps = { team: { blockAt: () => button }, behaviors: {} };
  return { sent, cart: new Carts(deps, io) };
}
const STATION = { ...NORTH, button: [1, 65, 40] };

test("a launch holds the button down, then puts it back as it was",
  async () => {
    const { sent, cart } = carts();
    await cart.launch("Qwen", STATION, 1, "z");
    assert.equal(sent.length, 3);
    assert.equal(sent[0], "setblock 1 65 40 minecraft:redstone_block");
    assert.match(sent[1], /Motion:\[0d,0\.0d,0\.9d\]/);
    assert.equal(sent[2],
      "setblock 1 65 40 minecraft:stone_button[face=floor,facing=north]");
  });

test("the button is put back even when the push fails", async () => {
  const { sent, cart } = carts((command) => {
    if (/Motion/.test(command)) throw new Error("timed out");
    return "";
  });
  await assert.rejects(cart.launch("Qwen", STATION, 1, "z"), /timed out/);
  assert.equal(sent.at(-1),
    "setblock 1 65 40 minecraft:stone_button[face=floor,facing=north]");
});

test("a button with no state is put back with no brackets", async () => {
  const { sent, cart } = carts(() => "",
    { name: "oak_button", getProperties: () => ({}) });
  await cart.launch("Qwen", STATION, -1, "x");
  assert.equal(sent.at(-1), "setblock 1 65 40 minecraft:oak_button");
});

test("with no button found the cart is only pushed", async () => {
  for (const block of [null, { name: "redstone_block" }]) {
    const { sent, cart } = carts(() => "", block);
    await cart.launch("Qwen", STATION, -1, "x");
    assert.equal(sent.length, 1);
    assert.match(sent[0], /Motion:\[-0\.9d,0\.0d,0d\]/);
  }
});

test("climbing in needs a cart near, and reports whether it worked",
  async () => {
    const none = carts();
    assert.equal(await none.cart.climbIn("Qwen"), false);
    assert.equal(none.sent.length, 1);
    const near = carts((command) => {
      if (/data get entity @s UUID/.test(command)) {
        return "has the following entity data: [I; 1, 2, 3, 4]";
      }
      return /if entity/.test(command) ? "Test passed" : "";
    });
    assert.equal(await near.cart.climbIn("Qwen"), true);
    assert.equal(near.sent.length, 3);
    assert.equal(near.sent[1],
      "ride Qwen mount 00000001-0000-0002-0000-000300000004");
  });

test("a ride with no cart to get out ends at once, nobody left in one",
  async () => {
    const { sent, cart } = carts();
    cart.dispense = async () => null;
    const host = { name: "Qwen" };
    assert.equal(await cart.ride(host, STATION, EAST, [], 60000), false);
    assert.equal(sent.length, 0);
  });

test("a ride gets out near the right station and leaves the cart",
  async () => {
    const { sent, cart } = carts((command) => (/data get entity @s Pos/
      .test(command) ? "has the following entity data: [38.5d, 64.0d, 1.5d]"
      : ""));
    cart.dispense = async () => "cart-uuid";
    const host = { name: "Qwen" };
    assert.equal(await cart.ride(host, STATION, EAST, [EAST], 60000), true);
    assert.ok(sent.length > 1);
    assert.equal(sent[0], "ride Qwen mount cart-uuid");
    assert.equal(sent.at(-1), "ride Qwen dismount");
  });

test("a ride from a stop with no button sets a cart down there and pushes "
  + "it off, or fails when it cannot get in", async () => {
  const { button, ...bare } = FAR;
  const ride = scripted([[0, -38], [0, 0], [0, 38]]);
  ride.cart.dispense = async () => assert.fail("no dispenser there");
  assert.equal(await ride.cart.ride({ name: "Qwen" }, bare, STATION,
    [STATION], 60000), true);
  assert.deepEqual(ride.pushes(), [1]);
  assert.equal(ride.sent[0],
    `summon minecraft:minecart ${bare.dispenser.map((block) => block + 0.5)
      .join(" ")}`);
  assert.ok(!ride.sent.some((command) => /redstone_block/.test(command)));
  const none = scripted([[0, -38]], [], "north_south", false);
  assert.equal(await none.cart.ride({ name: "Qwen" }, bare, STATION,
    [STATION], 60000), false);
});

test("a cart resting at a stop of its own line, or where the ride began, "
  + "is launched from there",
  async () => {
    const own = { ...MID, button: [1, 65, 21] };
    const { sent, cart } = scripted([[0, 22], [0, 22], [0, -38]]);
    cart.D.behaviors.stationCarts = [];
    await cart.ride({ name: "Qwen" }, STATION, FAR, [own, FAR], 60000);
    assert.ok(sent.includes("setblock 1 65 21 minecraft:redstone_block"));
    const first = scripted([[0, 38], [0, 38], [0, -38]]);
    first.cart.D.behaviors.stationCarts = [];
    await first.cart.ride({ name: "Qwen" }, STATION, FAR, [FAR], 60000);
    assert.equal(first.sent.filter((command) => command
      === "setblock 1 65 40 minecraft:redstone_block").length, 2);
  });

test("an empty cart is taken off the track, into the chest if there is one",
  async () => {
    const chest = [2, 64, 40];
    for (const [reply, station, stored] of [
      ["Killed Minecart", { ...STATION, chest }, 1],
      ["Killed Minecart", STATION, 0],
      ["No entity was found", { ...STATION, chest }, 0]]) {
      const { sent, cart } = carts(() => reply);
      let count = 0;
      cart.store = async (_, number) => { count += number; };
      await cart.putAway("Qwen", station);
      assert.equal(count, stored);
      assert.match(sent[0], /nbt=!\{Passengers:\[\{\}\]\}\]$/);
    }
  });

// Clears a track of two boxes. Carts 1 to 4 stand in the first one, cart 1
// beside a player; carts 3 and 4 are gone before the kill and before their
// position is read. Cart 5 stands in the second box.
async function cleared(station, empty = false) {
  const { sent, cart } = carts((command) => {
    if (empty) return "";
    if (/x=5,y=10,z=60,dx=4,dy=70,dz=0,nbt=!.*UUID$/.test(command)) {
      return [1, 2, 3, 4].map((id) => `[I; 0, 0, 0, ${id}]`).join("");
    }
    if (/x=20,y=10,z=10,dx=0,dy=70,dz=20,/.test(command)) {
      return "[I; 0, 0, 0, 5]";
    }
    if (/0001 if entity/.test(command)) return "Test passed";
    if (/[1235] Pos$/.test(command)) return "[7.5d, 16.1d, 60.5d]";
    return /^kill .*[125]$/.test(command) ? "Killed Minecart" : "No entity";
  });
  cart.D.team.humans = () => ["Abe"];
  const stored = [];
  cart.store = async (...what) => stored.push(what);
  const count = await cart.clearTrack(["9 60 5 60", "20 30 20 10"], station);
  return { count, stored, sent };
}

test("empty carts are taken off the track, but none beside a player",
  async () => {
    const station = { chest: [1, 2, 3] };
    const { count, stored, sent } = await cleared(station);
    assert.equal(count, 2);
    assert.deepEqual(stored, [[station, 2]]);
    const kill = (id) => `kill 00000000-0000-0000-0000-00000000000${id}`;
    const item = "execute positioned 7.5 16.1 60.5 run kill "
      + "@e[type=minecraft:item,distance=..2,sort=nearest,limit=1,"
      + 'nbt={Item:{id:"minecraft:minecart"}}]';
    assert.deepEqual(sent.filter((line) => /kill/.test(line)),
      [kill(2), item, kill(3), kill(5), item]);
  });

test("nothing is stored without a chest or without a cart", async () => {
  const bare = await cleared({});
  assert.deepEqual([bare.count, bare.stored], [2, []]);
  const none = await cleared({ chest: [1, 2, 3] }, true);
  assert.deepEqual([none.count, none.stored], [0, []]);
});

test("a cancelled ride stops, and the rider gets out", async () => {
  const { sent, cart } = carts();
  cart.dispense = async () => "cart-uuid";
  const host = { name: "Qwen", cancel: true };
  assert.equal(await cart.ride(host, STATION, EAST, [EAST], 60000), false);
  assert.deepEqual(sent.slice(-2), ["execute as Qwen on vehicle run data "
    + "merge entity @s {Motion:[0d,0d,0d]}", "ride Qwen dismount"]);
});

// a ride along a track down z: the cart is at each of positions in
// turn (x, z), then stays at the last; riding gives each answer to
// "is the bot in a cart" in turn, then yes
const MID = { dispenser: [0, 64, 20], stop: [[0, 64, 19], [0, 64, 21]],
  button: [1, 65, 20] };
const FAR = { dispenser: [0, 64, -40], stop: [[0, 64, -41], [0, 64, -39]],
  button: [1, 65, -40] };
function scripted(positions, riding = [], shape = "north_south",
  near = true) {
  const sent = [];
  const io = {
    rcon: async (command) => {
      sent.push(command);
      if (/on vehicle run data get entity @s Pos/.test(command)) {
        const spot = positions.length > 1 ? positions.shift() : positions[0];
        if (!spot) return "";
        const [x, z] = spot;
        return `has the following entity data: [${x}d, 64.0d, ${z}d]`;
      }
      if (/if entity @s\[type=minecraft:minecart\]/.test(command)) {
        return riding.length && !riding.shift() ? "Test failed"
          : "Test passed";
      }
      if (/data get entity @s UUID/.test(command)) {
        return near ? "has the following entity data: [I; 1, 2, 3, 4]" : "";
      }
      return "";
    },
    sleep: async () => {},
  };
  const button = { name: "stone_button", getProperties: () => ({}) };
  const rail = shape && { getProperties: () => ({ shape }) };
  const deps = {
    team: { blockAt: (x, y) => (y === 65 ? button : rail) },
    behaviors: { stationCarts: [STATION, MID, FAR] },
  };
  const cart = new Carts(deps, io);
  cart.dispense = async () => "cart-uuid";
  const pushes = () => sent.filter((command) => /Motion:.*[1-9]/.test(command))
    .map((command) => Math.sign(Number(command.match(/,(-?[\d.]+)d\]/)[1])));
  return { sent, cart, pushes };
}

test("a ride passes a stop on the way and is launched on from it",
  async () => {
    const { sent, cart, pushes } = scripted([[0, 38], [0, 30], [0, 22],
      [0, 22], [0, 10], [0, 10], [0, -38]]);
    assert.equal(await cart.ride({ name: "Qwen" }, STATION, FAR,
      [MID, FAR], 60000), true);
    assert.ok(sent.includes("setblock 1 65 20 minecraft:redstone_block"),
      "the button at the stop on the way is pressed");
    assert.equal(pushes().at(-1), -1, "past it, pushed on to the end");
  });

test("a bot that fell out climbs back in, and is not pushed at once",
  async () => {
    const { sent, cart, pushes } = scripted([[0, 30], [0, 30], [0, 30],
      [0, 30], [0, -38]], [false]);
    assert.equal(await cart.ride({ name: "Qwen" }, STATION, FAR, [FAR],
      60000), true);
    assert.ok(sent.includes(
      "ride Qwen mount 00000001-0000-0002-0000-000300000004"));
    // the launch, then one push once it rests after climbing in
    assert.deepEqual(pushes(), [-1, -1]);
  });

test("a cart stuck away from a stop is pushed back, and on again once"
  + " it gets nearer", async () => {
  const { cart, pushes } = scripted([[0, 30], [0, 30], [0, 30], [0, 30],
    [0, 20], [0, 20], [0, -38]]);
  assert.equal(await cart.ride({ name: "Qwen" }, STATION, FAR, [FAR],
    60000), true);
  // the launch, two pushes on, the third rest turns it, then on again
  assert.deepEqual(pushes(), [-1, -1, -1, 1, -1]);
});

test("a ride out of time gives up, and the rider gets out", async () => {
  const { sent, cart } = scripted([[0, 30]]);
  assert.equal(await cart.ride({ name: "Qwen" }, STATION, FAR, [FAR], 0),
    false);
  assert.equal(sent.at(-1), "ride Qwen dismount");
});

test("a resting cart is pushed along the rail it is on", async () => {
  const { sent, cart } = scripted([[5, 30], [5, 30], [0, -38]], [],
    "east_west");
  await cart.ride({ name: "Qwen" }, STATION, FAR, [FAR], 60000);
  assert.ok(sent.includes("execute as Qwen on vehicle run data merge "
    + "entity @s {Motion:[-0.9d,0.0d,0d]}"));
});

test("a bot that fell out with no cart near gives up the ride", async () => {
  const { sent, cart } = scripted([[0, 30], [0, 30], [0, -38]], [false],
    "north_south", false);
  assert.equal(await cart.ride({ name: "Qwen" }, STATION, FAR, [FAR],
    60000), false);
  assert.equal(sent.at(-1), "ride Qwen dismount");
});

test("a cart resting at a station is launched on, never turned round",
  async () => {
    // it rests at the stop on the way four times, then moves on
    const { pushes, cart } = scripted([[0, 38], [0, 22], [0, 22], [0, 22],
      [0, 22], [0, 22], [0, -38]]);
    await cart.ride({ name: "Qwen" }, STATION, FAR, [MID, FAR], 60000);
    assert.deepEqual(pushes(), [-1, -1, -1, -1, -1]);
  });

test("a reading with no cart under the bot is skipped", async () => {
  // no vehicle: the bot's own position is read, and none comes back
  const { sent, cart } = scripted([[0, 30], null, [0, -38]]);
  assert.equal(await cart.ride({ name: "Qwen" }, STATION, FAR, [FAR],
    60000), true);
  assert.ok(sent.includes("data get entity Qwen Pos"));
});

test("a rider stops walking before the ride", async () => {
  const stopped = [];
  const bot = { pathfinder: { setGoal: (goal) => stopped.push(goal) },
    clearControlStates: () => stopped.push("controls") };
  const { cart } = scripted([[0, -38]]);
  await cart.ride({ name: "Qwen", bot }, STATION, FAR, [FAR], 60000);
  assert.deepEqual(stopped, [null, "controls"]);
});

test("a station is near up to six blocks off, along x plus along z",
  async () => {
    // a ride ends at the first reading near the far station; one never
    // near runs out of time (30 ms)
    for (const [x, z, near] of [[2, -36, true], [2, -35, false]]) {
      const { cart } = scripted([[0, 30], [x, z]]);
      assert.equal(await cart.ride({ name: "Qwen" }, STATION, FAR, [FAR],
        near ? 60000 : 30), near, `at ${x}, ${z}`);
    }
  });

test("a cart that moved under a quarter block counts as resting", async () => {
  for (const [step, pushed] of [[0.24, true], [0.25, false]]) {
    const { pushes, cart } = scripted([[0, 30], [0, 30 - step], [0, -38]]);
    await cart.ride({ name: "Qwen" }, STATION, FAR, [FAR], 60000);
    assert.equal(pushes().length, pushed ? 2 : 1, `a step of ${step}`);
  }
});

test("a cart turned round that rolls back to a station is launched on",
  async () => {
    const { pushes, cart } = scripted([[0, 30], [0, 30], [0, 30], [0, 30],
      [0, 38], [0, 38], [0, -38]]);
    await cart.ride({ name: "Qwen" }, STATION, FAR, [FAR], 60000);
    assert.deepEqual(pushes(), [-1, -1, -1, 1, -1]);
  });

test("passing a stop on the way turns a cart back toward the next",
  async () => {
    // turned round on the way to MID, past it, then rests short of FAR
    const { pushes, cart } = scripted([[0, 30], [0, 30], [0, 30], [0, 30],
      [0, 22], [0, 27], [0, 27], [0, -38]]);
    await cart.ride({ name: "Qwen" }, STATION, FAR, [MID, FAR], 60000);
    assert.deepEqual(pushes(), [-1, -1, -1, 1, -1]);
  });

// [what it shows, stops, readings (x, z; off at x 10 a cart is near no
// station), the pushes after the launch]
const RESETS = [
  ["getting over a block nearer starts the count of rests again", [FAR],
    [[10, 30], [10, 30], [10, 30], [10, 28.9], [10, 28.9]], [-1, -1, -1]],
  ["a ride with no stops goes straight to alight", [], [[0, 30]], []],
  ["stops that leave out alight still end there", [MID],
    [[10, 30], [0, 22], [10, 15], [10, 15]], [-1]],
  ["passing a stop starts the count of rests again", [MID, FAR],
    [[10, 30], [10, 30], [10, 30], [0, 22], [10, 27], [10, 27], [10, 27]],
    [-1, -1, -1, -1]],
  ["passing a stop sets how near the next one is", [MID, FAR],
    [[10, 30], [0, 22], [10, 27], [10, 27], [10, 27], [10, 27], [10, -10],
      [10, -10]], [-1, -1, 1, -1]],
  ["getting nearer sets how near it is", [FAR],
    [[10, 30], [10, 10], [10, 10], [10, 10], [10, 10]], [-1, -1, 1]],
  ["a block nearer or less is not getting nearer", [FAR],
    [[10, 30], [10, 30], [10, 30], [10, 29], [10, 29]], [-1, -1, 1]],
  ["a station starts the count of rests again", [FAR],
    [[10, 20], [10, 20], [10, 20], [0, 38], [0, 38], [10, 25], [10, 25],
      [10, 25]], [-1, -1, -1, -1, -1]],
  ["after turning round it counts its rests again", [FAR],
    [[10, 30], [10, 30], [10, 30], [10, 30], [10, 30]], [-1, -1, 1, 1]],
];
for (const [what, stops, readings, after] of RESETS) {
  test(what, async () => {
    const { pushes, cart } = scripted([...readings, [0, -38]]);
    await cart.ride({ name: "Qwen" }, STATION, FAR, stops, 60000);
    assert.deepEqual(pushes(), [-1, ...after]);
  });
}

test("with no rail under it, a cart is pushed along the farther axis",
  async () => {
    const { sent, cart } = scripted([[5, 30], [5, 30], [0, -38]], [], null);
    await cart.ride({ name: "Qwen" }, STATION, FAR, [FAR], 60000);
    assert.ok(sent.includes("execute as Qwen on vehicle run data merge "
      + "entity @s {Motion:[0d,0.0d,-0.9d]}"));
  });

test("a bot out of a cart is placed where it stands", async () => {
  const { cart } = scripted([]);
  cart.io.rcon = async (command) => (/on vehicle/.test(command) ? ""
    : "has the following entity data: [1.5d, 64.0d, 2d]");
  assert.deepEqual(await cart.cartPos("Qwen"), { x: 1.5, y: 64, z: 2 });
});
