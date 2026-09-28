const mineflayer = require('mineflayer');
const bot = mineflayer.createBot({ host: 'viaproxy', port: 25568, username: 'TimeProbe', version: '26.1', auth: 'offline' });
bot._client.on('update_time', (p) => console.log('update_time packet:', JSON.stringify(p, (k, v) => typeof v === 'bigint' ? v.toString() : v)));
bot.once('spawn', () => {
  console.log('spawned, dimension', bot.game.dimension);
  let n = 0;
  const iv = setInterval(() => {
    console.log('bot.time:', JSON.stringify({ time: bot.time.time, timeOfDay: bot.time.timeOfDay, day: bot.time.day, isDay: bot.time.isDay, doDaylightCycle: bot.time.doDaylightCycle, clocks: bot.time.clocks }));
    if (++n >= 3) { clearInterval(iv); bot.quit(); process.exit(0); }
  }, 3000);
});
bot.on('kicked', (r) => { console.log('kicked', r); process.exit(1); });
bot.on('error', (e) => { console.log('error', e.message); });
setTimeout(() => { console.log('timeout'); process.exit(2); }, 40000);
