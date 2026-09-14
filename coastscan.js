// Find the nearest large body of water in each cardinal direction from the city walls. Writes coast.json.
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
const bot = mineflayer.createBot({ host: "viaproxy", port: 25568, username: "Surveyor", version: "26.1", auth: "offline" });
bot.on("error", (e) => console.error("error", e.message));
bot.once("spawn", async () => {
  await rcon("gamemode spectator Surveyor");
  const DIRS = { west: [-1, 0], north: [0, -1], south: [0, 1] }; // east is the known harbor
  const bases = { west: [-72, 26], north: [-13, -10], south: [-13, 62] };
  const out = {};
  for (const [dir, [dx, dz]] of Object.entries(DIRS)) {
    const [bx, bz] = bases[dir];
    const hits = [];
    for (let d = 0; d <= 260; d += 4) {
      const x = bx + dx * d, z = bz + dz * d;
      await rcon(`tp Surveyor ${x} 100 ${z}`);
      if (d % 40 === 0) { await sleep(1500); await bot.waitForChunksToLoad().catch(() => {}); await sleep(1000); }
      let waterCount = 0, top = null;
      for (let y = 90; y >= 40; y--) {
        const b = bot.blockAt(new Vec3(x, y, z));
        if (!b) continue;
        if (top === null && b.name !== "air") top = [y, b.name];
        if (/water/.test(b.name)) waterCount++;
      }
      hits.push({ d, x, z, top, water: waterCount > 0 });
    }
    const firstWater = hits.find((h) => h.water);
    const run = hits.filter((h) => h.water).length;
    out[dir] = { firstWaterAt: firstWater?.d ?? null, waterSamples: run, samples: hits.length, detail: hits };
  }
  fs.writeFileSync("/app/coast.json", JSON.stringify(out));
  console.log(Object.entries(out).map(([k, v]) => `${k}: firstWater=${v.firstWaterAt} run=${v.waterSamples}/${v.samples}`).join("  "));
  await rcon("tp Surveyor -13 69 26");
  await rcon("gamemode creative Surveyor");
  bot.quit();
  setTimeout(() => process.exit(0), 1000);
});
