// Spectator scan of the restaurant site; writes backups/<name>.json in the lodge_before format + prints a surface map.
const fs = require("fs"); const mineflayer = require("mineflayer"); const { Vec3 } = require("vec3");
const { rcon } = require("../lib/core");
const [x1, y1, z1, x2, y2, z2] = [-86, 60, 74, -34, 100, 100];
const out = process.argv[2] || "backups/restaurant_before_2026-09-17.json";
const bot = mineflayer.createBot({ host: "viaproxy", port: 25568, username: "Scanner", version: "26.1", auth: "offline" });
bot.once("spawn", async () => {
  await rcon("gamemode spectator Scanner"); await rcon(`tp Scanner ${(x1 + x2) / 2} 85 ${(z1 + z2) / 2}`);
  await new Promise((r) => setTimeout(r, 6000));
  const palette = [], idx = new Map(), data = [];
  const top = {};
  for (let y = y1; y <= y2; y++) for (let z = z1; z <= z2; z++) for (let x = x1; x <= x2; x++) {
    const b = bot.blockAt(new Vec3(x, y, z)); const n = b ? b.name : null;
    if (n === null) { data.push(-1); continue; }
    if (!idx.has(n)) { idx.set(n, palette.length); palette.push(n); }
    data.push(idx.get(n));
    if (n !== "air" && n !== "cave_air" && !n.includes("leaves")) top[`${x},${z}`] = { y, n };
  }
  fs.writeFileSync(out, JSON.stringify({ x1, y1, z1, x2, y2, z2, palette, data }));
  const nat = /^(grass_block|dirt|stone|sand|gravel|water|coarse_dirt|podzol|moss_block|short_grass|tall_grass|fern|dandelion|poppy|andesite|diorite|granite|clay|snow|seagrass|kelp|sandstone|mud|rooted_dirt)$/;
  const ch = (t) => !t ? "?" : t.n === "water" ? "~" : /log|leaves/.test(t.n) ? "T" : /path|gravel|planks_slab|cobblestone|stone_bricks|smooth_stone/.test(t.n) && t.y <= 69 ? "=" : nat.test(t.n) ? (t.y === 68 ? "." : t.y < 68 ? "_" : t.y === 69 ? "," : "^") : "#";
  console.log("map x " + x1 + ".." + x2 + " (cols), z " + z1 + ".." + z2 + " (rows); . = ground y68 , = y69 ^ higher, # = built, T tree, ~ water, = path");
  console.log("     " + Array.from({ length: x2 - x1 + 1 }, (_, i) => (i % 10 === 0 ? String(Math.abs(x1 + i) % 100).padStart(2, "0")[0] : " ")).join(""));
  for (let z = z1; z <= z2; z++) console.log(String(z).padStart(4) + " " + Array.from({ length: x2 - x1 + 1 }, (_, i) => ch(top[`${x1 + i},${z}`])).join(""));
  const built = {}; for (const [k, t] of Object.entries(top)) if (ch(t) === "#") built[t.n] = (built[t.n] || 0) + 1;
  console.log("built-surface blocks:", JSON.stringify(built));
  console.log("null cells:", data.filter((d) => d === -1).length, "of", data.length);
  await rcon("gamemode spectator Scanner"); bot.quit(); setTimeout(() => process.exit(0), 500);
});
bot.on("kicked", (r) => { console.log("kicked", r); process.exit(1); });
setTimeout(() => { console.log("timeout"); process.exit(2); }, 90000);
