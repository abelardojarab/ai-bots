// Town Festivals, Galas, and Living Events
// Orchestrates Market Days, Titanic Galas, and Aiden House celebrations with fireworks, feasts, and music.
const { rcon, log, sleep } = require("./core");

const COLORS = [
  "16711680", // red
  "65280",    // green
  "255",      // blue
  "16776960", // yellow
  "16711935", // magenta
  "65535",    // cyan
  "16753920", // orange
  "11141375", // light purple
];

async function launchFirework(x, y, z, shape = "burst") {
  const c1 = COLORS[Math.floor(Math.random() * COLORS.length)];
  const c2 = COLORS[Math.floor(Math.random() * COLORS.length)];
  const nbt = `{LifeTime:25,FireworksItem:{id:"firework_rocket",count:1,components:{"minecraft:fireworks":{explosions:[{shape:"${shape}",colors:[I;${c1}],fade_colors:[I;${c2}]}]}}}}`;
  await rcon(`summon minecraft:firework_rocket ${x} ${y} ${z} ${nbt}`);
}

class TownEvents {
  constructor(D) {
    this.D = D;
    this.activeEvent = null;
  }

  async launchFireworksShow(points, count = 6, delayMs = 600) {
    for (let i = 0; i < count; i++) {
      const pt = points[i % points.length];
      const offsetX = (Math.random() - 0.5) * 4;
      const offsetZ = (Math.random() - 0.5) * 4;
      await launchFirework(pt.x + offsetX, pt.y, pt.z + offsetZ, i % 2 === 0 ? "burst" : "large_ball");
      await sleep(delayMs);
    }
  }

  // ---------------- 0. Stadium fireworks ----------------
  async startStadiumFireworks(host, rockets = 16) {
    const D = this.D;
    await rcon(`tellraw @a ["",{"text":"[City Stadium] ","color":"gold","bold":true},{"text":"Fireworks over the stadium! ","color":"yellow"},{"text":"Look up at 0 69 161.","color":"gray"}]`);
    await rcon(`playsound minecraft:ui.toast.challenge_complete ambient @a 0 70 161 1 1`);
    const sky = [{ x: -25, y: 72, z: 147 }, { x: 25, y: 72, z: 147 }, { x: 25, y: 72, z: 175 }, { x: -25, y: 72, z: 175 }, { x: 0, y: 72, z: 161 }];
    await this.launchFireworksShow(sky, rockets, 500);
    D.team.addWork({ by: host ? host.name : "town", type: "event", label: "fireworks show over the City Stadium", status: "done", x: 0, z: 161 });
    return "Stadium fireworks launched!";
  }
  // a short burst for a goal
  async goalFireworks(x, z) { return this.launchFireworksShow([{ x, y: 71, z }], 3, 350); }

  // ---------------- 1. Market Day ----------------
  async startMarketDay(host) {
    const D = this.D;
    const plaza = D.allPlaces?.()?.plaza || { x: 13, y: 69, z: 26 };
    await rcon(`tellraw @a ["",{"text":"[Wolf Ridge Festival] ","color":"gold","bold":true},{"text":"It's Market Day in Wolf Ridge! ","color":"yellow"},{"text":"Head to the plaza stalls for trades, festivities, and community news!","color":"white"}]`);
    await rcon(`playsound minecraft:ui.toast.challenge_complete ambient @a ${plaza.x} ${plaza.y} ${plaza.z} 1 1`);

    // Fireworks over the plaza
    const plazaSky = [{ x: plaza.x, y: plaza.y + 4, z: plaza.z }];
    this.launchFireworksShow(plazaSky, 5, 800).catch(() => {});

    // Move available NPCs to market stalls
    const stalls = Object.values(D.allPlaces?.() || {}).filter((p) => p.kind === "market stall");
    const npcs = D.team.online().filter((m) => !m.sleepingNow && !m.running);
    npcs.forEach((ai, idx) => {
      const dest = stalls[idx % (stalls.length || 1)] || plaza;
      ai.gotoPlace(dest.desc || "plaza", null).catch(() => {});
    });

    D.team.addWork({ by: host ? host.name : "town", type: "event", label: "hosted Market Day at the plaza", status: "done", x: plaza.x, z: plaza.z });
    return "Market Day started!";
  }

  // ---------------- 2. Titanic Gala ----------------
  async startTitanicGala(host) {
    const D = this.D;
    await rcon(`tellraw @a ["",{"text":"[Titanic Gala] ","color":"gold","bold":true},{"text":"The Grand Gala aboard the RMS Titanic has begun! ","color":"yellow"},{"text":"Gather in the Grand Saloon for fireworks, music, and dining!","color":"white"}]`);
    await rcon(`playsound minecraft:ui.toast.challenge_complete ambient @a 86 68 20 1 1`);

    // Launch fireworks over the harbor and ship masts
    const harborPoints = [
      { x: 86, y: 76, z: 30 },  // bow
      { x: 86, y: 76, z: 10 },  // midship
      { x: 86, y: 76, z: -10 }, // stern
      { x: 63, y: 72, z: 32 },  // gangway
    ];
    this.launchFireworksShow(harborPoints, 8, 700).catch(() => {});

    // Play music disc in Grand Saloon
    await rcon(`playsound minecraft:music_disc.cat record @a 86 68 20 2.5 1`);

    // Ensure celebratory cakes in the dining room and kitchen
    const tables = [[83, 68, -3], [88, 68, -3], [83, 68, 0], [88, 68, 0], [83, 68, 3], [88, 68, 3]];
    for (const [tx, ty, tz] of tables) {
      await rcon(`setblock ${tx} ${ty + 1} ${tz} minecraft:cake replace`);
    }

    // Direct bots to the Titanic Grand Saloon
    const npcs = D.team.online().filter((m) => !m.sleepingNow);
    for (const ai of npcs) {
      ai.gotoPlace("titanic grand saloon", null).catch(() => {});
    }

    D.team.addWork({ by: host ? host.name : "town", type: "event", label: "hosted the Grand Gala on the RMS Titanic with fireworks", status: "done", x: 86, z: 20 });
    return "Titanic Gala started!";
  }

  // ---------------- 3. Aiden's House Gala ----------------
  async startAidenHouseGala(host) {
    const D = this.D;
    const aidenHouse = D.allPlaces?.()?.["aiden house"] || { x: -81, y: 69, z: 154 };
    await rcon(`tellraw @a ["",{"text":"[Mansion Gala] ","color":"gold","bold":true},{"text":"Grand Gala at Aiden's House! ","color":"yellow"},{"text":"Celebrating with fireworks over the mansion grounds!","color":"white"}]`);
    await rcon(`playsound minecraft:ui.toast.challenge_complete ambient @a ${aidenHouse.x} ${aidenHouse.y} ${aidenHouse.z} 1 1`);

    // Fireworks over courtyard and roof
    const mansionPoints = [
      { x: aidenHouse.x, y: aidenHouse.y + 12, z: aidenHouse.z },
      { x: aidenHouse.x - 20, y: aidenHouse.y + 15, z: aidenHouse.z + 10 },
      { x: aidenHouse.x + 10, y: aidenHouse.y + 12, z: aidenHouse.z - 10 },
    ];
    this.launchFireworksShow(mansionPoints, 8, 700).catch(() => {});

    // Direct bots to Aiden's House
    const npcs = D.team.online().filter((m) => !m.sleepingNow);
    for (const ai of npcs) {
      ai.gotoPlace("aiden house", null).catch(() => {});
    }

    D.team.addWork({ by: host ? host.name : "town", type: "event", label: "hosted the Grand Gala at Aiden's House with fireworks", status: "done", x: aidenHouse.x, z: aidenHouse.z });
    return "Aiden's House Gala started!";
  }
}

module.exports = { TownEvents, launchFirework };
