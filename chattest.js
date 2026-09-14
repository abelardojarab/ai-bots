// One-off: a test player that talks to the AIs and prints the replies.
const mineflayer = require("mineflayer");
const lines = JSON.parse(process.env.LINES);
const bot = mineflayer.createBot({ host: "viaproxy", port: 25568, username: "Tester", version: "26.1", auth: "offline" });
bot.on("chat", (u, m) => { if (u !== "Tester") console.log(`<${u}> ${m}`); });
bot.on("error", (e) => console.error("error", e.message));
bot.once("spawn", async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  await sleep(3000);
  for (const [msg, wait] of lines) {
    console.log(`>>> ${msg}`);
    bot.chat(msg);
    await sleep(wait);
  }
  bot.quit();
  setTimeout(() => process.exit(0), 1000);
});
