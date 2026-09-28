const mineflayer = require("mineflayer"); const { Vec3 } = require("vec3"); const { rcon } = require("../lib/core");
const bot = mineflayer.createBot({ host: "viaproxy", port: 25568, username: "Scanner", version: "26.1", auth: "offline" });
bot.once("spawn", async () => {
  await rcon("gamemode spectator Scanner"); await rcon("tp Scanner -65 78 83"); await new Promise((r) => setTimeout(r, 5000));
  const ab = (n) => n === "air" ? "." : n.includes("stairs") ? "S" : n.includes("planks") ? "P" : n.includes("fence") ? "f" : n.includes("quartz") ? "Q" : n.includes("blackstone") ? "B" : n.includes("glass") ? "g" : n[0].toUpperCase();
  for (let y = 69; y <= 89; y++) {
    let row = String(y).padStart(3) + " ";
    for (let z = 79; z <= 87; z++) { for (let x = -68; x <= -62; x++) { const b = bot.blockAt(new Vec3(x, y, z)); row += ab(b ? b.name : "?"); } row += " | "; }
    console.log(row);
  }
  console.log("cols: x -68..-62 per z-group; groups z 79..87");
  bot.quit(); setTimeout(() => process.exit(0), 300);
});
setTimeout(() => process.exit(2), 40000);
