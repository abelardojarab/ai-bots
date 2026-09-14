const { rcon } = require("./lib/core");
const A = require("./config/areas.json"); const areas = A.areas ?? A;
const names = ["powered_rail","rail","chest","stone_button","dispenser","detector_rail","activator_rail"];
(async () => {
  for (const k of Object.keys(areas).filter((k) => k.endsWith("station"))) {
    const p = areas[k].areas.platform; const hits = [];
    for (let y = 73; y <= 75; y++) for (let dx = -7; dx <= 7; dx++) for (let dz = -7; dz <= 7; dz++) {
      const x = p.x + dx, z = p.z + dz;
      for (const n of names) { const r = await rcon(`execute if block ${x} ${y} ${z} minecraft:${n}`); if (/passed/.test(r ?? "")) { hits.push(`${n}@${x},${y},${z}`); break; } }
    }
    console.log(k, JSON.stringify(p), hits.join(" "));
  }
  process.exit(0);
})();
