// One-off city survey: doors, walkable ground, dark interior spots, and nearby water. Writes survey.json.
const fs = require("fs");
const net = require("net");
const mineflayer = require("mineflayer");
const { Vec3 } = require("vec3");
const { RCON_PASSWORD } = require("/secrets/secrets.js");

const CITY = { minX: -71, maxX: 45, minZ: -9, maxZ: 61 };

function rcon(cmd) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(25575, "minecraft-java");
    let buf = Buffer.alloc(0);
    const send = (id, type, body) => {
      const b = Buffer.from(body + "\0\0", "utf8");
      const p = Buffer.alloc(12 + b.length);
      p.writeInt32LE(8 + b.length, 0); p.writeInt32LE(id, 4); p.writeInt32LE(type, 8); b.copy(p, 12);
      sock.write(p);
    };
    sock.on("connect", () => send(1, 3, RCON_PASSWORD));
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readInt32LE(0)) {
        const len = buf.readInt32LE(0);
        const id = buf.readInt32LE(4);
        const body = buf.subarray(12, 4 + len - 2).toString();
        buf = buf.subarray(4 + len);
        if (id === 1) send(2, 2, cmd);
        else if (id === 2) { sock.end(); resolve(body); }
      }
    });
    sock.on("error", reject);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const bot = mineflayer.createBot({ host: "viaproxy", port: 25568, username: "Surveyor", version: "26.1", auth: "offline" });
bot.on("error", (e) => console.error("error", e.message));
bot.on("kicked", (r) => console.error("kicked", JSON.stringify(r)));
bot.once("spawn", async () => {
  await rcon("gamemode spectator Surveyor");
  await rcon("tp Surveyor -13 110 26");
  await sleep(4000);
  await bot.waitForChunksToLoad().catch(() => {});
  await sleep(8000);

  const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
  const solid = (b) => b && b.boundingBox === "block";
  const open = (b) => b && b.boundingBox === "empty" && !/water|lava/.test(b.name);

  const doorIds = Object.values(bot.registry.blocksByName).filter((b) => /_door$/.test(b.name)).map((b) => b.id);
  const DIR = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
  const doors = bot.findBlocks({
    point: new Vec3(-13, 75, 26), matching: doorIds, maxDistance: 110, count: 5000,
    useExtraInfo: (b) => b.getProperties().half === "lower",
  }).filter((p) => p.x >= CITY.minX && p.x <= CITY.maxX && p.z >= CITY.minZ && p.z <= CITY.maxZ)
    .map((p) => {
      const b = at(p.x, p.y, p.z);
      const f = b.getProperties().facing;
      const d = DIR[f] || [0, 0];
      const front = at(p.x + d[0], p.y, p.z + d[1]);
      const back = at(p.x - d[0], p.y, p.z - d[1]);
      return { x: p.x, y: p.y, z: p.z, name: b.name, facing: f, skyFront: front?.skyLight ?? -1, skyBack: back?.skyLight ?? -1 };
    });

  const grid = {};
  let loaded = 0, missing = 0;
  for (let x = CITY.minX; x <= CITY.maxX; x++) {
    for (let z = CITY.minZ; z <= CITY.maxZ; z++) {
      const g = at(x, 68, z), a = at(x, 69, z), b = at(x, 70, z);
      if (!g || !a || !b) { missing++; continue; }
      loaded++;
      grid[`${x},${z}`] = [g.name, open(a) ? 1 : 0, open(b) ? 1 : 0];
    }
  }

  const dark = [];
  for (let x = CITY.minX + 1; x < CITY.maxX; x++) {
    for (let z = CITY.minZ + 1; z < CITY.maxZ; z++) {
      for (let y = 69; y <= 100; y++) {
        const c = at(x, y, z);
        if (!c || c.name !== "air") continue;
        if (c.skyLight !== 0) continue;
        if (c.light >= 8) continue;
        if (!solid(at(x, y - 1, z)) && !/carpet|slab|stairs/.test(at(x, y - 1, z)?.name ?? "")) continue;
        if (!open(at(x, y + 1, z))) continue;
        let ceil = -1;
        for (let dy = 2; dy <= 8; dy++) {
          const above = at(x, y + dy, z);
          if (above && above.name !== "air") { ceil = y + dy; break; }
        }
        const ceilBlock = ceil > 0 ? at(x, ceil, z) : null;
        dark.push([x, y, z, c.light, ceil, ceilBlock && ceilBlock.boundingBox === "block" ? 1 : 0]);
      }
    }
  }

  let water = 0, sampled = 0;
  const waterCols = [];
  for (let x = 46; x <= 110; x += 2) {
    for (let z = -9; z <= 61; z += 2) {
      const w = at(x, 62, z);
      if (!w) continue;
      sampled++;
      if (/water/.test(w.name)) { water++; if (x <= 60) waterCols.push([x, z]); }
    }
  }

  fs.writeFileSync("/app/survey.json", JSON.stringify({ doors, grid, dark, sea: { water, sampled, nearWall: waterCols } }));
  console.log(`doors=${doors.length} grid loaded=${loaded} missing=${missing} dark=${dark.length} water=${water}/${sampled}`);
  await rcon("gamemode creative Surveyor");
  bot.quit();
  setTimeout(() => process.exit(0), 1000);
});
