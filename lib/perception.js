// Seeing: what a player or NPC is looking at (from their position + facing), and a short report on the area around a
// point (lights, dark spots, plants, buildings, creatures). Uses every NPC's loaded world through the team.
const { POST_PIECE } = require("./lampposts");
const IGNORE_RAY = /^(air|cave_air|void_air|light|short_grass|tall_grass|fern|seagrass|structure_void)$/;
const LIGHTS = /^(lantern|soul_lantern|torch|wall_torch|soul_torch|soul_wall_torch|redstone_torch|redstone_wall_torch|sea_lantern|glowstone|shroomlight|redstone_lamp|jack_o_lantern|end_rod|campfire|soul_campfire|light|.*candle|.*froglight|copper_bulb|.*_copper_bulb|beacon)$/;
const FLOWERS = /(flower|tulip|daisy|orchid|allium|bluet|poppy|dandelion|cornflower|lily_of_the_valley|rose_bush|lilac|peony|sunflower|torchflower|azalea)/;
const STATIONS = /^(lectern|composter|barrel|smoker|blast_furnace|brewing_stand|cartography_table|fletching_table|grindstone|loom|smithing_table|stonecutter|cauldron)$/;

function dir(yaw, pitch) {
  const r = (yaw * Math.PI) / 180, p = (pitch * Math.PI) / 180;
  return { x: -Math.sin(r) * Math.cos(p), y: -Math.sin(p), z: Math.cos(r) * Math.cos(p) };
}
function compass(yaw) {
  const y = ((yaw % 360) + 360) % 360;
  return ["south", "southwest", "west", "northwest", "north", "northeast", "east", "southeast"][Math.round(y / 45) % 8];
}
const pretty = (n) => String(n).replace(/^minecraft:/, "").replace(/_/g, " ");

function raycast(team, eye, d, max = 48) {
  let lastKey = "";
  for (let t = 0.3; t <= max; t += 0.25) {
    const x = Math.floor(eye.x + d.x * t), y = Math.floor(eye.y + d.y * t), z = Math.floor(eye.z + d.z * t);
    const key = `${x},${y},${z}`;
    if (key === lastKey) continue;
    lastKey = key;
    const b = team.blockAt(x, y, z);
    if (!b) return { unloaded: true, dist: t };
    if (!IGNORE_RAY.test(b.name)) return { block: b, x, y, z, dist: t };
  }
  return null;
}

// What someone is seeing right now.
function viewOf(team, name, who) {
  if (!who) return null;
  const eye = { x: who.x, y: who.y + 1.62, z: who.z };
  const center = raycast(team, eye, dir(who.yaw, who.pitch), 64);
  const counts = {}, lights = [];
  for (let dyaw = -35; dyaw <= 35; dyaw += 10) {
    for (let dp = -20; dp <= 30; dp += 10) {
      const hit = raycast(team, eye, dir(who.yaw + dyaw, who.pitch + dp), 32);
      if (!hit?.block) continue;
      counts[hit.block.name] = (counts[hit.block.name] ?? 0) + 1;
      if (LIGHTS.test(hit.block.name)) lights.push(hit.block.name);
    }
  }
  const seen = [];
  const fwd = dir(who.yaw, 0);
  for (const e of team.entities()) {
    const dx = e.position.x - who.x, dz = e.position.z - who.z, dist = Math.hypot(dx, dz);
    if (dist < 0.5 || dist > 32) continue;
    const cos = (dx * fwd.x + dz * fwd.z) / dist;
    if (cos < 0.6) continue;
    const label = e.type === "player" ? e.username : pretty(e.name ?? e.displayName ?? e.type);
    if (label && label !== name) seen.push(`${label} (${Math.round(dist)} blocks)`);
  }
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => pretty(k));
  let text = `${name} is at ${Math.floor(who.x)} ${Math.floor(who.y)} ${Math.floor(who.z)} facing ${compass(who.yaw)}`;
  if (center?.block) text += `, looking at ${pretty(center.block.name)} ${Math.round(center.dist)} blocks away (${center.x} ${center.y} ${center.z})`;
  else if (center?.unloaded) text += ", looking far away";
  else text += ", looking at open sky";
  if (top.length) text += `; in view: ${top.join(", ")}`;
  if (lights.length) text += `; lights in view: ${[...new Set(lights.map(pretty))].join(", ")}`;
  if (seen.length) text += `; can see: ${seen.slice(0, 8).join(", ")}`;
  return { text, center, front: { x: who.x + fwd.x * 2, y: who.y, z: who.z + fwd.z * 2 } };
}

// A short report on the surroundings of a point.
function areaReport(team, c, radius = 12) {
  const cx = Math.floor(c.x), cy = Math.floor(c.y), cz = Math.floor(c.z);
  const lightPos = [], groundLanterns = [], stats = { flowers: 0, trees: 0, paths: 0, water: 0, doors: 0, beds: 0, stations: 0, glass: 0 };
  const lightKinds = {};
  const standable = [];
  for (let x = cx - radius; x <= cx + radius; x++) {
    for (let z = cz - radius; z <= cz + radius; z++) {
      for (let y = cy - 4; y <= cy + 8; y++) {
        const b = team.blockAt(x, y, z);
        if (!b || b.name === "air") continue;
        const n = b.name;
        if (LIGHTS.test(n)) {
          lightPos.push({ x, y, z });
          let kind = pretty(n);
          if (n === "lantern" || n === "soul_lantern") {
            const below = team.blockAt(x, y - 1, z);
            if (b.getProperties().hanging) kind = "hanging lantern";
            else if (below && POST_PIECE.test(below.name)) {
              kind = "lantern on a post";
            } else {
              let roofed = false;
              for (let dy = 1; dy <= 8; dy++) { const a = team.blockAt(x, y + dy, z); if (a && a.name !== "air" && a.name !== "light") { roofed = true; break; } }
              kind = roofed ? "lantern standing on a floor indoors" : "lantern sitting on the ground outdoors";
              if (!roofed) groundLanterns.push({ x, y, z, ground: below?.name });
            }
          }
          if (n === "light") kind = "hidden light block";
          lightKinds[kind] = (lightKinds[kind] ?? 0) + 1;
        }
        if (FLOWERS.test(n)) stats.flowers++;
        if (/_log$/.test(n)) stats.trees++;
        if (n === "dirt_path") stats.paths++;
        if (n === "water") stats.water++;
        if (/_door$/.test(n) && b.getProperties().half === "lower") stats.doors++;
        if (/_bed$/.test(n) && b.getProperties().part === "head") stats.beds++;
        if (STATIONS.test(n)) stats.stations++;
        if (/glass/.test(n)) stats.glass++;
        if (y >= cy - 2 && y <= cy + 2 && (x + z) % 2 === 0 && b.boundingBox === "block") {
          const f = team.blockAt(x, y + 1, z), h = team.blockAt(x, y + 2, z);
          if (f && h && f.name === "air" && h.name === "air") standable.push({ x, y: y + 1, z });
        }
      }
    }
  }
  const dark = standable.filter((s) => !lightPos.some((l) => Math.abs(l.x - s.x) + Math.abs(l.y - s.y) + Math.abs(l.z - s.z) <= 11));
  const creatures = {};
  for (const e of team.entities()) {
    if (Math.abs(e.position.x - cx) > radius + 4 || Math.abs(e.position.z - cz) > radius + 4) continue;
    const label = e.type === "player" ? e.username : pretty(e.name ?? e.type);
    creatures[label] = (creatures[label] ?? 0) + 1;
  }
  const lightText = Object.entries(lightKinds).map(([k, v]) => `${v} ${k}${v > 1 && !k.endsWith("s") ? "s" : ""}`).join(", ") || "no lights";
  const darkPct = standable.length ? Math.round((dark.length / standable.length) * 100) : 0;
  const text = `Area within ${radius} blocks of ${cx} ${cy} ${cz}: lights: ${lightText}; ${darkPct}% of walkable spots are far from any light; ` +
    `${stats.flowers} flowers, ${stats.trees} tree logs, ${stats.paths} path blocks, ${stats.water} water, ${stats.doors} doors, ${stats.beds} beds, ${stats.stations} villager workstations; ` +
    `creatures: ${Object.entries(creatures).map(([k, v]) => `${v} ${k}`).join(", ") || "none"}.` +
    (groundLanterns.length ? ` Note: ${groundLanterns.length} lanterns are just sitting on the ground outdoors - lamp posts or hanging lanterns usually look nicer.` : "");
  return { text, groundLanterns, dark, darkPct, lightKinds, stats, creatures };
}

module.exports = { viewOf, areaReport, raycast, dir, compass };
