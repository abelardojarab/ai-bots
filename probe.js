// One-off: print block layers of a box. BOX="x1 y1 z1 x2 y2 z2" TP="x y z". Output: probe.json + a legend print per y.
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
const [x1, y1, z1, x2, y2, z2] = process.env.BOX.split(/\s+/).map(Number);
const bot = mineflayer.createBot({ host: "viaproxy", port: 25568, username: "Surveyor", version: "26.1", auth: "offline" });
bot.on("error", (e) => console.error("error", e.message));
bot.once("spawn", async () => {
  await rcon("gamemode spectator Surveyor");
  await rcon(`tp Surveyor ${process.env.TP}`);
  await sleep(3000);
  await bot.waitForChunksToLoad().catch(() => {});
  await sleep(4000);
  const out = {};
  for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) for (let x = x1; x <= x2; x++) {
    const b = bot.blockAt(new Vec3(x, y, z));
    const props = b ? b.getProperties() : {};
    out[`${x},${y},${z}`] = b ? b.name + (Object.keys(props).length ? "[" + Object.entries(props).map(([k, v]) => `${k}=${v}`).join(",") + "]" : "") : null;
  }
  fs.writeFileSync("/app/probe.json", JSON.stringify(out));
  console.log("blocks", Object.keys(out).length);
  await rcon("tp Surveyor -13 69 26");
  await rcon("gamemode creative Surveyor");
  bot.quit();
  setTimeout(() => process.exit(0), 1000);
});
