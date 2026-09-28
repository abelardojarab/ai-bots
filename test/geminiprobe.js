const mineflayer = require('mineflayer');
const bot = mineflayer.createBot({ host: 'viaproxy', port: 25568, username: 'TimeProbe', version: '26.1', auth: 'offline' });
const t0 = Date.now();
bot.on('messagestr', (m) => { if (/gemini/i.test(m)) console.log(((Date.now()-t0)/1000).toFixed(1)+'s', m.slice(0, 200)); });
bot.once('spawn', () => { setTimeout(() => { console.log('asking...'); bot.chat('Gemini, quick question: what is the town called? one sentence please'); }, 3000); });
bot.on('kicked', (r) => { console.log('kicked', r); process.exit(1); });
setTimeout(() => { console.log('done'); bot.quit(); process.exit(0); }, 90000);
