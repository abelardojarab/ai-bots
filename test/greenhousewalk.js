const mineflayer = require("mineflayer"); const { pathfinder, Movements, goals } = require("mineflayer-pathfinder"); const { rcon } = require("../lib/core");
const bot = mineflayer.createBot({ host: "viaproxy", port: 25568, username: "Walker2", version: "26.1", auth: "offline" });
bot.loadPlugin(pathfinder);
const targets = [[-46,69,87],[-54,69,86],[-64,69,78]];
bot.once("spawn", async () => {
  await rcon("gamemode survival Walker2"); await rcon("tp Walker2 34.5 69 43.5");
  await new Promise(r => setTimeout(r, 2000));
  bot.pathfinder.setMovements(new Movements(bot));
  for (const [x,y,z] of targets) {
    const ok = await new Promise((res) => {
      bot.pathfinder.setGoal(new goals.GoalNear(x, y, z, 2));
      const t0 = Date.now();
      const iv = setInterval(() => {
        if (!bot.pathfinder.isMoving() && bot.pathfinder.goal === null) { clearInterval(iv); res(true); }
        else if (Date.now() - t0 > 30000) { clearInterval(iv); res(false); }
      }, 500);
      bot.once("goal_reached", () => { clearInterval(iv); res(true); });
    });
    console.log(`${ok ? "REACHED" : "FAILED"} target ${x},${y},${z} at`, bot.entity.position);
  }
  process.exit(0);
});
bot.on("kicked", (r) => { console.log("kicked", r); process.exit(1); });
setTimeout(() => process.exit(2), 120000);
