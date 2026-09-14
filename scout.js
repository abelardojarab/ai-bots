// One-off terrain scout: coarse heightmap + water map around the city. Writes scout.json.
const fs = require("fs");
const net = require("net");
const mineflayer = require("mineflayer");
const { Vec3 } = require("vec3");
const { RCON_PASSWORD } = require("/secrets/secrets.js");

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

const STEP = 4;
const AREA = { minX: -230, maxX: 200, minZ: -170, maxZ: 230 };
const bot = mineflayer.createBot({ host: "viaproxy", port: 25568, username: "Surveyor", version: "26.1", auth: "offline" });
bot.on("error", (e) => console.error("error", e.message));
bot.once("spawn", async () => {
  await rcon("gamemode spectator Surveyor");
  const cells = {};
  const stops = [];
  for (let x = AREA.minX + 60; x <= AREA.maxX; x += 120) for (let z = AREA.minZ + 60; z <= AREA.maxZ; z += 120) stops.push([x, z]);
  for (const [sx, sz] of stops) {
    await rcon(`tp Surveyor ${sx} 120 ${sz}`);
    await sleep(3000);
    await bot.waitForChunksToLoad().catch(() => {});
    await sleep(3000);
    for (let x = sx - 64; x < sx + 64; x += STEP) {
      for (let z = sz - 64; z < sz + 64; z += STEP) {
        if (x < AREA.minX || x > AREA.maxX || z < AREA.minZ || z > AREA.maxZ) continue;
        const key = `${x},${z}`;
        if (cells[key]) continue;
        let top = null;
        for (let y = 110; y >= 40; y--) {
          const b = bot.blockAt(new Vec3(x, y, z));
          if (!b) break;
          if (b.name === "air" || /leaves|log|grass$|short_grass|tall_grass|fern|flower|vine|snow$/.test(b.name)) continue;
          top = [y, b.name]; break;
        }
        if (top) cells[key] = top;
      }
    }
  }
  fs.writeFileSync("/app/scout.json", JSON.stringify({ step: STEP, area: AREA, cells }));
  console.log(`cells=${Object.keys(cells).length}`);
  await rcon("tp Surveyor -13 69 26");
  await rcon("gamemode creative Surveyor");
  bot.quit();
  setTimeout(() => process.exit(0), 1000);
});
