// One-off: find the bounding box of a generated woodland mansion near the test area. Writes mansion_scan.json.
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
  const MARK = new Set(["dark_oak_planks", "birch_planks", "cobblestone", "dark_oak_log", "white_wool", "cobblestone_stairs"]);
  const hits = { minX: 1e9, maxX: -1e9, minY: 1e9, maxY: -1e9, minZ: 1e9, maxZ: -1e9 };
  const perY = {};
  const cols = {};
  for (const [sx, sz] of [[4940, 4940], [5060, 4940], [4940, 5060], [5060, 5060]]) {
    await rcon(`tp Surveyor ${sx} 140 ${sz}`);
    await sleep(3000);
    await bot.waitForChunksToLoad().catch(() => {});
    await sleep(3000);
    for (let x = sx - 60; x < sx + 60; x++) for (let z = sz - 60; z < sz + 60; z++) {
      for (let y = 40; y <= 140; y++) {
        const b = bot.blockAt(new Vec3(x, y, z));
        if (!b || !MARK.has(b.name)) continue;
        hits.minX = Math.min(hits.minX, x); hits.maxX = Math.max(hits.maxX, x);
        hits.minY = Math.min(hits.minY, y); hits.maxY = Math.max(hits.maxY, y);
        hits.minZ = Math.min(hits.minZ, z); hits.maxZ = Math.max(hits.maxZ, z);
        if (b.name === "dark_oak_planks") perY[y] = (perY[y] ?? 0) + 1;
        if (b.name === "cobblestone") cols[y] = (cols[y] ?? 0) + 1;
      }
    }
  }
  fs.writeFileSync("/app/mansion_scan.json", JSON.stringify({ hits, perY, cols }));
  console.log(JSON.stringify(hits));
  console.log("dark_oak_planks per y:", JSON.stringify(perY));
  console.log("cobblestone per y:", JSON.stringify(cols));
  await rcon("tp Surveyor -13 69 26");
  await rcon("gamemode creative Surveyor");
  bot.quit();
  setTimeout(() => process.exit(0), 1000);
});
