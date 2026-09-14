// One-off: strip literal quote marks from sign text (written in the old JSON-string format).
const net = require("net");
const mineflayer = require("mineflayer");
const { Vec3 } = require("vec3");
const { RCON_PASSWORD } = require("/secrets/secrets.js");
function rcon(cmd) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(25575, "minecraft-java");
    let buf = Buffer.alloc(0);
    const send = (id, type, body) => { const b = Buffer.from(body + "\0\0", "utf8"); const p = Buffer.alloc(12 + b.length); p.writeInt32LE(8 + b.length, 0); p.writeInt32LE(id, 4); p.writeInt32LE(type, 8); b.copy(p, 12); sock.write(p); };
    sock.on("connect", () => send(1, 3, RCON_PASSWORD));
    sock.on("data", (d) => { buf = Buffer.concat([buf, d]); while (buf.length >= 4 && buf.length >= 4 + buf.readInt32LE(0)) { const len = buf.readInt32LE(0); const id = buf.readInt32LE(4); const body = buf.subarray(12, 4 + len - 2).toString(); buf = buf.subarray(4 + len); if (id === 1) send(2, 2, cmd); else if (id === 2) { sock.end(); resolve(body); } } });
    sock.on("error", reject);
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STOPS = [[-13, 26], [-60, 20], [30, 20], [40, 30], [-13, 120], [-50, 160], [20, 160], [-110, 145], [-110, 110], [-110, 180], [70, 20]];
const bot = mineflayer.createBot({ host: "viaproxy", port: 25568, username: "Surveyor", version: "26.1", auth: "offline" });
bot.on("error", (e) => console.error("error", e.message));
bot.once("spawn", async () => {
  await rcon("gamemode spectator Surveyor");
  const ids = Object.values(bot.registry.blocksByName).filter((b) => /_sign$/.test(b.name)).map((b) => b.id);
  const done = new Set();
  let fixed = 0, total = 0;
  const q = (s) => JSON.stringify(s);
  for (const [sx, sz] of STOPS) {
    await rcon(`tp Surveyor ${sx} 110 ${sz}`);
    await sleep(2500);
    await bot.waitForChunksToLoad().catch(() => {});
    await sleep(2500);
    for (const p of bot.findBlocks({ point: new Vec3(sx, 80, sz), matching: ids, maxDistance: 80, count: 2000 })) {
      const key = `${p.x},${p.y},${p.z}`;
      if (done.has(key)) continue;
      done.add(key); total++;
      const r = await rcon(`data get block ${p.x} ${p.y} ${p.z}`);
      if (!r || !r.includes(`'"`)) continue;
      const side = (name) => {
        const m = r.match(new RegExp(`${name}: \\{[^}]*?messages: \\[([^\\]]*)\\]`));
        if (!m) return null;
        const lines = [...m[1].matchAll(/'((?:[^'\\\\]|\\\\.)*)'|"((?:[^"\\\\]|\\\\.)*)"/g)].map((x) => (x[1] ?? x[2]).replace(/^"(.*)"$/, "$1"));
        return lines.length === 4 ? lines : null;
      };
      const front = side("front_text"), back = side("back_text");
      const parts = [];
      if (front) parts.push(`front_text:{messages:[${front.map(q).join(",")}]}`);
      if (back) parts.push(`back_text:{messages:[${back.map(q).join(",")}]}`);
      if (!parts.length) continue;
      await rcon(`data merge block ${p.x} ${p.y} ${p.z} {${parts.join(",")}}`);
      fixed++;
    }
  }
  console.log(`signs seen=${total} fixed=${fixed}`);
  await rcon("tp Surveyor -13 69 26");
  await rcon("gamemode creative Surveyor");
  bot.quit();
  setTimeout(() => process.exit(0), 1000);
});
