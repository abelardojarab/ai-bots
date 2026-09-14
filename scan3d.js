// One-off 3D block dump of the city + ocean district. Writes scan3d.json: {palette, regions:[{x1,y1,z1,x2,y2,z2,data}]}
// data is a flat array of palette indices ordered y, z, x (x innermost); -1 = not loaded.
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

const REGIONS = process.env.REGIONS ? JSON.parse(process.env.REGIONS) : [
  { x1: -72, x2: 46, z1: -10, z2: 62, y1: 62, y2: 150 },
  { x1: -72, x2: 46, z1: 62, z2: 192, y1: 60, y2: 100 },
];
const palette = [];
const palIdx = new Map();
const idx = (name) => {
  if (!palIdx.has(name)) { palIdx.set(name, palette.length); palette.push(name); }
  return palIdx.get(name);
};

const bot = mineflayer.createBot({ host: "viaproxy", port: 25568, username: "Surveyor", version: "26.1", auth: "offline" });
bot.on("error", (e) => console.error("error", e.message));
bot.once("spawn", async () => {
  await rcon("gamemode spectator Surveyor");
  const out = [];
  for (const r of REGIONS) {
    const nx = r.x2 - r.x1 + 1, ny = r.y2 - r.y1 + 1, nz = r.z2 - r.z1 + 1;
    const data = new Int16Array(nx * ny * nz).fill(-1);
    for (let sx = r.x1 + 24; sx <= r.x2 + 24; sx += 48) {
      for (let sz = r.z1 + 24; sz <= r.z2 + 24; sz += 48) {
        await rcon(`tp Surveyor ${sx} 110 ${sz}`);
        await sleep(2500);
        await bot.waitForChunksToLoad().catch(() => {});
        await sleep(2500);
        for (let y = r.y1; y <= r.y2; y++) for (let z = Math.max(r.z1, sz - 32); z <= Math.min(r.z2, sz + 32); z++) for (let x = Math.max(r.x1, sx - 32); x <= Math.min(r.x2, sx + 32); x++) {
          const i = (y - r.y1) * nz * nx + (z - r.z1) * nx + (x - r.x1);
          if (data[i] !== -1) continue;
          const b = bot.blockAt(new Vec3(x, y, z));
          if (!b) continue;
          const props = b.getProperties();
          const keep = ["facing", "half", "type", "axis", "shape", "hanging", "part", "open"].filter((k) => props[k] !== undefined);
          data[i] = idx(b.name + (keep.length ? "[" + keep.map((k) => `${k}=${props[k]}`).join(",") + "]" : ""));
        }
      }
    }
    let missing = 0; for (const v of data) if (v === -1) missing++;
    console.log(`region ${JSON.stringify(r)} missing=${missing}`);
    out.push({ ...r, data: Array.from(data) });
  }
  fs.writeFileSync(process.env.OUT || "/app/scan3d.json", JSON.stringify({ palette, regions: out }));
  console.log(`palette=${palette.length}`);
  await rcon("tp Surveyor -13 69 26");
  await rcon("gamemode creative Surveyor");
  bot.quit();
  setTimeout(() => process.exit(0), 1000);
});
