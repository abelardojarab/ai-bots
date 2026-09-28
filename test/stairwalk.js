const mineflayer = require("mineflayer"); const { pathfinder, Movements, goals } = require("mineflayer-pathfinder"); const { rcon } = require("../lib/core");
const bot = mineflayer.createBot({ host: "viaproxy", port: 25568, username: "Walker", version: "26.1", auth: "offline" });
bot.loadPlugin(pathfinder);
bot.once("spawn", async () => {
  await rcon("gamemode survival Walker"); await rcon("tp Walker -59.5 69 84.5");
  await new Promise(r => setTimeout(r, 2000));
  bot.pathfinder.setMovements(new Movements(bot));
  bot.pathfinder.setGoal(new goals.GoalNear(-59, 84, 89, 2));
  const start = Date.now();
  bot.on("goal_reached", () => { console.log("REACHED", bot.entity.position, "in", Date.now()-start, "ms"); process.exit(0); });
  setTimeout(() => { console.log("FAILED to reach top; stuck at", bot.entity.position); process.exit(1); }, 45000);
});
bot.on("kicked", (r) => { console.log("kicked", r); process.exit(2); });
bot.on("error", (e) => console.log("error", e.message));
