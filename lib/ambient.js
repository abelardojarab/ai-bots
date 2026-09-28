// Zone & Ambient Audio Engine: triggers immersive, contextual soundscapes
// when human players enter key landmarks (Titanic, Baker Street, London Stations, Science Tower, Stadium, Plaza, Aiden's Mansion).
// Uses 100% vanilla /playsound commands -- works for both Java and Bedrock crossplay clients!
const { rcon, log, sleep, locate } = require("./core");

const ZONES = {
  titanic: {
    name: "RMS Titanic & Ocean Harbor",
    bounds: { x1: 45, x2: 110, z1: -25, z2: 60, y1: 62, y2: 95 },
    enterSounds: [
      // Deep resonant Titanic steam foghorn blast
      { sound: "minecraft:item.goat_horn.sound.0", pitch: 0.50, vol: 1.0, delay: 0 },
      { sound: "minecraft:item.goat_horn.sound.0", pitch: 0.55, vol: 1.0, delay: 650 },
      // Brass ship's bell
      { sound: "minecraft:block.bell.resonate", pitch: 0.85, vol: 1.0, delay: 1300 },
      // Ocean spray & harbor water
      { sound: "minecraft:entity.generic.splash", pitch: 0.80, vol: 0.9, delay: 700 },
    ],
    ambientSounds: [
      { sound: "minecraft:block.furnace.fire_crackle", pitch: 0.6, vol: 0.8, delay: 0 },
      { sound: "minecraft:item.goat_horn.sound.0", pitch: 0.50, vol: 0.7, delay: 1000 },
    ],
    ambientInterval: 60000,
  },
  baker_street: {
    name: "Baker Street (Sherlock Holmes & London)",
    bounds: { x1: -45, x2: -10, z1: -22, z2: 10, y1: 65, y2: 90 },
    enterSounds: [
      // Big Ben Westminster Quarters (4-bell chime sequence)
      { sound: "minecraft:block.bell.use", pitch: 0.75, vol: 1.0, delay: 0 },
      { sound: "minecraft:block.bell.use", pitch: 0.95, vol: 1.0, delay: 350 },
      { sound: "minecraft:block.bell.use", pitch: 0.85, vol: 1.0, delay: 350 },
      { sound: "minecraft:block.bell.use", pitch: 0.60, vol: 1.0, delay: 350 },
      { sound: "minecraft:block.bell.resonate", pitch: 0.60, vol: 1.0, delay: 450 },
      // Sherlock Holmes violin / mystery chords
      { sound: "minecraft:block.note_block.flute", pitch: 0.80, vol: 1.0, delay: 700 },
      { sound: "minecraft:block.note_block.flute", pitch: 0.95, vol: 1.0, delay: 350 },
      { sound: "minecraft:block.note_block.flute", pitch: 1.20, vol: 1.0, delay: 350 },
      // Steam locomotive arrival whistle & hiss
      { sound: "minecraft:item.goat_horn.sound.1", pitch: 1.35, vol: 0.8, delay: 500 },
      { sound: "minecraft:block.fire.extinguish", pitch: 0.70, vol: 0.8, delay: 400 },
    ],
    ambientSounds: [
      { sound: "minecraft:block.bell.resonate", pitch: 0.70, vol: 0.7, delay: 0 },
      { sound: "minecraft:entity.minecart.riding", pitch: 0.90, vol: 0.6, delay: 800 },
    ],
    ambientInterval: 60000,
  },
  paddington: {
    name: "Paddington West Station",
    bounds: { x1: -75, x2: -48, z1: 8, z2: 30, y1: 67, y2: 85 },
    enterSounds: [
      { sound: "minecraft:block.bell.use", pitch: 1.1, vol: 0.9, delay: 0 },
      { sound: "minecraft:item.goat_horn.sound.1", pitch: 1.25, vol: 0.9, delay: 400 },
      { sound: "minecraft:block.fire.extinguish", pitch: 0.65, vol: 0.8, delay: 500 },
    ],
    ambientSounds: [
      { sound: "minecraft:entity.minecart.riding", pitch: 0.9, vol: 0.6, delay: 0 },
    ],
    ambientInterval: 60000,
  },
  charing_cross: {
    name: "Charing Cross East Station",
    bounds: { x1: 26, x2: 48, z1: 28, z2: 50, y1: 67, y2: 85 },
    enterSounds: [
      { sound: "minecraft:block.bell.use", pitch: 1.0, vol: 0.9, delay: 0 },
      { sound: "minecraft:item.goat_horn.sound.1", pitch: 1.30, vol: 0.8, delay: 450 },
      { sound: "minecraft:block.fire.extinguish", pitch: 0.70, vol: 0.7, delay: 400 },
    ],
    ambientInterval: 60000,
  },
  victoria: {
    name: "Victoria South Station",
    bounds: { x1: -15, x2: 15, z1: 178, z2: 205, y1: 67, y2: 85 },
    enterSounds: [
      { sound: "minecraft:block.bell.use", pitch: 0.80, vol: 0.9, delay: 0 },
      { sound: "minecraft:item.goat_horn.sound.1", pitch: 1.15, vol: 0.8, delay: 450 },
      { sound: "minecraft:block.fire.extinguish", pitch: 0.70, vol: 0.7, delay: 400 },
    ],
    ambientInterval: 60000,
  },
  science_tower: {
    name: "Science Tower",
    bounds: { x1: 25, x2: 48, z1: 15, z2: 42, y1: 67, y2: 165 },
    enterSounds: [
      { sound: "minecraft:block.amethyst_block.chime", pitch: 1.2, vol: 1.0, delay: 0 },
      { sound: "minecraft:block.amethyst_block.resonate", pitch: 1.5, vol: 1.0, delay: 300 },
      { sound: "minecraft:block.enchantment_table.use", pitch: 1.1, vol: 0.8, delay: 400 },
      { sound: "minecraft:block.beacon.ambient", pitch: 1.3, vol: 0.8, delay: 500 },
    ],
    ambientSounds: [
      { sound: "minecraft:block.amethyst_block.resonate", pitch: 1.0, vol: 0.6, delay: 0 },
    ],
    ambientInterval: 60000,
  },
  stadium: {
    name: "City Stadium",
    bounds: { x1: -38, x2: 38, z1: 135, z2: 188, y1: 67, y2: 85 },
    enterSounds: [
      { sound: "minecraft:item.goat_horn.sound.2", pitch: 1.10, vol: 1.0, delay: 0 },
      { sound: "minecraft:entity.player.levelup", pitch: 1.50, vol: 0.9, delay: 400 },
      { sound: "minecraft:block.note_block.snare", pitch: 1.00, vol: 0.8, delay: 400 },
    ],
    ambientSounds: [
      { sound: "minecraft:block.note_block.bass", pitch: 0.8, vol: 0.5, delay: 0 },
    ],
    ambientInterval: 60000,
  },
  plaza: {
    name: "Central Plaza",
    bounds: { x1: -10, x2: 25, z1: 10, z2: 42, y1: 67, y2: 76 },
    enterSounds: [
      { sound: "minecraft:block.note_block.harp", pitch: 1.0, vol: 0.8, delay: 0 },
      { sound: "minecraft:block.note_block.chime", pitch: 1.2, vol: 0.8, delay: 250 },
      { sound: "minecraft:block.note_block.bell", pitch: 1.5, vol: 0.7, delay: 250 },
    ],
    ambientSounds: [
      { sound: "minecraft:block.note_block.chime", pitch: 1.2, vol: 0.5, delay: 0 },
    ],
    ambientInterval: 75000,
  },
  aiden_house: {
    name: "Aiden's Woodland Mansion",
    bounds: { x1: -145, x2: -70, z1: 95, z2: 190, y1: 67, y2: 105 },
    enterSounds: [
      { sound: "minecraft:block.note_block.bass", pitch: 0.50, vol: 1.0, delay: 0 },
      { sound: "minecraft:block.note_block.bass", pitch: 0.60, vol: 1.0, delay: 250 },
      { sound: "minecraft:block.note_block.bass", pitch: 0.75, vol: 1.0, delay: 250 },
      { sound: "minecraft:block.bell.resonate", pitch: 0.70, vol: 0.8, delay: 400 },
    ],
    ambientSounds: [
      { sound: "minecraft:block.candle.ambient", pitch: 1.0, vol: 0.6, delay: 0 },
      { sound: "minecraft:block.furnace.fire_crackle", pitch: 0.8, vol: 0.5, delay: 1000 },
    ],
    ambientInterval: 75000,
  },
};

class AmbientEngine {
  constructor(team) {
    this.team = team;
    this.playerZones = new Map();
    this.lastPlayed = new Map();
  }

  inZone(pos, bounds) {
    if (!pos || pos.x === undefined) return false;
    return (
      pos.x >= bounds.x1 && pos.x <= bounds.x2 &&
      pos.z >= bounds.z1 && pos.z <= bounds.z2 &&
      pos.y >= bounds.y1 && pos.y <= bounds.y2
    );
  }

  zoneAt(pos) {
    for (const [key, zone] of Object.entries(ZONES)) {
      if (this.inZone(pos, zone.bounds)) return key;
    }
    return null;
  }

  async playSound(player, soundDef) {
    const category = soundDef.category || "ambient";
    const vol = soundDef.vol !== undefined ? soundDef.vol : 1.0;
    const pitch = soundDef.pitch !== undefined ? soundDef.pitch : 1.0;
    await rcon(`execute at ${player} run playsound ${soundDef.sound} ${category} ${player} ~ ~ ~ ${vol} ${pitch}`);
  }

  async playSequence(player, sounds) {
    if (!sounds || !sounds.length) return;
    for (const s of sounds) {
      if (s.delay) await sleep(s.delay);
      await this.playSound(player, s);
    }
  }

  async tick() {
    if (!this.team) return;
    const humans = this.team.humans ? this.team.humans() : [];
    if (!humans.length) return;

    for (const player of humans) {
      let pos = this.team.snapshot?.players?.[player];
      if (!pos || Date.now() - (pos.at || 0) > 8000) {
        const fresh = await locate(player);
        if (fresh) {
          pos = { ...fresh, at: Date.now() };
          if (this.team.snapshot?.players) this.team.snapshot.players[player] = pos;
        }
      }
      if (!pos) continue;

      const currentZoneKey = this.zoneAt(pos);
      const prevZoneKey = this.playerZones.get(player);

      if (currentZoneKey !== prevZoneKey) {
        this.playerZones.set(player, currentZoneKey);
        if (currentZoneKey) {
          const zone = ZONES[currentZoneKey];
          const cooldownKey = `${player}:${currentZoneKey}:enter`;
          const last = this.lastPlayed.get(cooldownKey) || 0;
          if (Date.now() - last > 40000) {
            this.lastPlayed.set(cooldownKey, Date.now());
            log("ambient", `${player} entered ${zone.name} -> playing atmospheric soundscape`);
            await this.playSequence(player, zone.enterSounds);
          }
        }
      } else if (currentZoneKey) {
        const zone = ZONES[currentZoneKey];
        const ambientSounds = zone.ambientSounds || (zone.ambientSound ? [zone.ambientSound] : []);
        if (ambientSounds.length) {
          const ambientKey = `${player}:${currentZoneKey}:ambient`;
          const last = this.lastPlayed.get(ambientKey) || 0;
          const interval = zone.ambientInterval || 60000;
          if (Date.now() - last > interval) {
            this.lastPlayed.set(ambientKey, Date.now());
            await this.playSequence(player, ambientSounds);
          }
        }
      }
    }
  }
}

module.exports = { AmbientEngine, ZONES };
