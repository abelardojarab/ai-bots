const mineflayer = require('mineflayer'); const { Vec3 } = require('vec3'); const { rcon } = require('../lib/core');
const bot = mineflayer.createBot({ host: 'viaproxy', port: 25568, username: 'SleepProbe', version: '26.1', auth: 'offline' });
bot.on('messagestr', (m, pos) => console.log('msg[' + pos + ']:', m.slice(0, 160)));
bot._client.on('game_state_change', (p) => console.log('game_state_change', JSON.stringify(p)));
bot.on('sleep', () => console.log('EVENT sleep: bot.isSleeping=' + bot.isSleeping));
bot.once('spawn', async () => {
  await rcon('gamemode survival SleepProbe'); await rcon('tp SleepProbe -22.5 71 27.5');
  await new Promise(r => setTimeout(r, 4000));
  const t = await rcon('time query day'); console.log('server', t, '| bot.time.timeOfDay', bot.time.timeOfDay);
  const bed = bot.blockAt(new Vec3(-22, 70, 26)); console.log('bed block:', bed && bed.name, JSON.stringify(bed && bed.getProperties && bed.getProperties()));
  const tt = Number((t || '').match(/(\d+) tick/)?.[1]); if (Number.isFinite(tt)) { bot.time.timeOfDay = tt % 24000; }
  try { await bot.sleep(bed); console.log('SLEEP OK, isSleeping=' + bot.isSleeping); await new Promise(r => setTimeout(r, 3000)); await bot.wake(); console.log('woke'); }
  catch (e) { console.log('sleep error:', e.message); await new Promise(r => setTimeout(r, 3000)); }
  process.exit(0);
});
bot.on('kicked', (r) => { console.log('kicked', r); process.exit(1); });
setTimeout(() => { console.log('timeout'); process.exit(2); }, 60000);
