const { Skills } = require("../lib/skills");
const S = new Skills();
(async () => {
  const note =
    "[CITY CHEST REGISTRY & LA CUISINE FRAN\u00c7AISE HANGOUT DUTY] Two "
    + "additions to the town systems (2026-09-18). (1) City-wide chest "
    + "registry: lib/chests.js merges the City Storehouse's category chests "
    + "(config/storehouse.json) with any other building's own labeled chests "
    + "declared in config/behaviors.json (e.g. the restaurant's garde-manger "
    + "sortedChests). D.chests.describe() is now in every NPC's persona "
    + "context, so any NPC can answer 'where is X kept' or 'what's in the Y "
    + "chest' without visiting it - when a new building gets its own "
    + "sorted/labeled chests, add its {item: [x,y,z]} map to behaviors.json "
    + "and list it in chests.js's EXTRA_SOURCES so it's known city-wide, the "
    + "same way the storehouse always has been. (2) The 'kitchen' duty "
    + "(lib/npc/activities.js kitchenDuty, every "
    + "schedules.restaurantMinutes) now ends with a hangout phase: the NPC "
    + "sits at a random caf\u00e9 spot in La Cuisine Fran\u00e7aise, eats a "
    + "random dish it just cooked (removed from inventory right after via "
    + "bot.consume(), so it's a real in-game meal, not just flavor text), "
    + "and if another free NPC happens to be nearby it strikes up a short "
    + "one-line-each conversation (each NPC speaks in its own persona/model) "
    + "about something restaurant-related - logged as team.addWork type "
    + "'hangout', which the mayor's hourly review folds into town "
    + "reflections/memories the normal way, so these visits become part of "
    + "the NPCs' remembered history. The 'kitchen' duty is assigned via "
    + "team.rotate so it isn't always the same NPC (currently Qwen or "
    + "Mistral, whichever unpaid NPC is free). Gemini (the paid mayor) is a "
    + "deliberate exception to 'paid NPCs only work when asked': a second "
    + "duty (schedules.restaurantMayorMinutes, default once per day) sends "
    + "Gemini to do the same kitchen-and-hangout routine once daily as a "
    + "standing exception written into config/behaviors.json.schedules.";
  const s = await S.upsert({ name: "city chest registry and restaurant hangout duty", note, sources: [], by: "Claude (for DaddyAbe79)" });
  console.log("skill", s.slug, "v" + s.version); process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
