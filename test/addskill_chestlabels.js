const { Skills } = require("../lib/skills");
const S = new Skills();
const idx = S.index();
(async () => {
  const civic = idx.skills["civic-signage-door-labels"];
  const add = `
CHEST & ROOM LABELS (2026-09-27, the restaurant's chest signs showed "bread" WITH quote marks and many chests had none)
- Every chest, barrel and copper chest people use gets a label naming what is inside: dark oak wall sign, glowing yellow, right above the container (or on its open side when the block above is taken). A container with nothing in it gets stocked or labeled by its job (Raw Food, Fuel, Smoker Output, Blaze Powder).
- Sign text is PLAIN: messages:["Bread","","",""]. Never messages:['"Bread"'] (JSON-string format from JSON.stringify) - Minecraft 26.x prints the quote marks. Max 15 characters a line; long names wrap over lines, never get cut ("Restaurant & Ba").
- Register every chest label (group "chest") and room sign (group "room") in labels.json and place it through Labels.rebuild - never a raw data merge. Declare item chests in behaviors.json (sortedChests / stockChests / pantry) so lib/chests.js knows them; test/labels.test.js fails if one has no label or a line has quotes.
- Maintenance strips quote marks from any sign it sees (Labels.unquoteSign) and makelabels keeps chest/room labels.`;
  const s1 = await S.upsert({ name: civic.name, note: civic.note.trim() + "\n" + add, sources: ["lib/labels.js unquoteSign/missingChestLabels", "test/labels.test.js"], by: "Claude (for DaddyAbe79)" });
  const reg = idx.skills["city-chest-registry-and-restaurant-hangout-duty"];
  const s2 = await S.upsert({ name: reg.name, note: reg.note.trim() + " (3) LABELS: every registered chest (sortedChests, plus the restaurant's stockChests upstairs and the pantry barrels - boulangerie counter: wheat, sugar, eggs, cocoa beans, pumpkins, sweet berries; brasserie: bowls, mushrooms, potatoes, carrots, beetroot) must have a group 'chest' sign in labels.json with plain unquoted text; when you add a chest to the registry, register its sign the same day (see Civic Signage & Door Labels).", sources: ["test/labels.test.js"], by: "Claude (for DaddyAbe79)" });
  console.log(s1.slug, "v" + s1.version, s2.slug, "v" + s2.version); process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
