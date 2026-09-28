const { Skills } = require("../lib/skills");
const S = new Skills();
(async () => {
  const note = `[STRUCTURE ATLAS & EXPEDITIONS] (2026-09-28) Wolf Ridge keeps an atlas of every village, outpost, dungeon, temple and ruin outside the city (structures.json, lib/structures.js, in every NPC's context as "Structure atlas").
- Each entry: name, structure id, x z, who has visited, and from the type: what we'd get there (loot, trades, resources), danger 0-5, and whether it is worth a rail line from the nearest wall station (value >= 4 and <= 1200 blocks) or a road/boat trip first.
- Visits are recorded automatically: anyone (player or NPC) within 48 blocks of an entry is logged as a visitor, and the visit goes into the work log (type "expedition") so it becomes town history.
- The cartographers (the scheduler's "atlasDiscover", twice a day) ask the server where the nearest structures of each kind are and add new ones within 3000 blocks. The cartographer villagers Edmund (villages/towns) and Conrad (dungeons/danger) sell a named compass that points at each structure (emeralds + a compass).
- ACTION: structures [list | about <name> | found <what> | discover]. "found" records a new place where the player stands. To go, use ACTION: lead <name> or goto <name> - structure names resolve like places.
- When a player wants adventure, suggest the best unvisited entry (high value, danger that fits the group) and tell them what to bring: trial chambers and monuments want armor, food and water breathing; the ancient city wants wool and silence (the Warden cannot be fought).
- Placing a structure: never raw /place. Use node tools/structures.js place <id> <x> <z> (checks for flat dry land or open water, moves up to 160 blocks to a better site, diffs the area and props up floating parts, adds it to the atlas), then populate <x> <z> village|wild <biome> for villagers, golems, animals and a supply barrel. analyze/fix <x> <z> checks a structure that is already there.`;
  const s = await S.upsert({ name: "structure atlas and expeditions", note, sources: ["lib/structures.js", "tools/structures.js", "structures.json"], by: "Claude (for DaddyAbe79)" });
  console.log("skill", s.slug, "v" + s.version); process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
