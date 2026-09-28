const mineflayer = require('mineflayer');
const bot = mineflayer.createBot({ host: 'viaproxy', port: 25568, username: 'TellProbe', version: '26.1', auth: 'offline' });
const t0 = Date.now();
bot.on('whisper', (u, m) => console.log(((Date.now()-t0)/1000).toFixed(1)+'s whisper event fired: from', u, ':', m));
bot.on('messagestr', (m) => console.log(((Date.now()-t0)/1000).toFixed(1)+'s messagestr:', m.slice(0,200)));
bot.once('spawn', () => {
  setTimeout(() => { console.log('sending /msg Gemini hello via whisper test'); bot.chat('/msg Gemini hello, can you hear my whisper?'); }, 3000);
});
bot.on('kicked', (r) => { console.log('kicked', r); process.exit(1); });
setTimeout(() => { console.log('done'); process.exit(0); }, 40000);
