// Dark-spot survey for the ocean district (platform, aquarium, water park, stadium) and the tower. Writes dark2.json.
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

const REGIONS = [
  { name: "ocean-district", minX: -71, maxX: 45, minZ: 61, maxZ: 191, minY: 68, maxY: 155, center: [-13, 100, 125] },
  { name: "tower", minX: 25, maxX: 45, minZ: 22, maxZ: 42, minY: 68, maxY: 148, center: [35, 100, 32] },
];

const bot = mineflayer.createBot({ host: "viaproxy", port: 25568, username: "Surveyor", version: "26.1", auth: "offline" });
bot.on("error", (e) => console.error("error", e.message));
bot.once("spawn", async () => {
  await rcon("gamemode spectator Surveyor");
  const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
  const solid = (b) => b && b.boundingBox === "block";
  const open = (b) => b && b.boundingBox === "empty" && !/water|lava/.test(b.name);
  const allDark = [];
  for (const r of REGIONS) {
    await rcon(`tp Surveyor ${r.center[0]} ${r.center[1]} ${r.center[2]}`);
    await sleep(4000);
    await bot.waitForChunksToLoad().catch(() => {});
    await sleep(6000);
    for (let x = r.minX; x <= r.maxX; x += 1) {
      for (let z = r.minZ; z <= r.maxZ; z += 1) {
        for (let y = r.minY; y <= r.maxY; y += 1) {
          const c = at(x, y, z);
          if (!c || c.name !== "air") continue;
          if (c.skyLight !== 0) continue;
          if (c.light >= 8) continue;
          const below = at(x, y - 1, z);
          if (!solid(below) && !/carpet|slab|stairs/.test(below?.name ?? "")) continue;
          if (!open(at(x, y + 1, z))) continue;
          allDark.push([r.name, x, y, z, c.light]);
        }
      }
    }
    console.log(`${r.name}: scanned, dark so far ${allDark.length}`);
  }
  fs.writeFileSync("/app/dark2.json", JSON.stringify(allDark));
  console.log(`total dark cells: ${allDark.length}`);
  await rcon("tp Surveyor -13 69 26");
  await rcon("gamemode creative Surveyor");
  bot.quit();
  setTimeout(() => process.exit(0), 1000);
});
