// The city's look, from config/behaviors.json "cityStyle": the real
// cities it mixes, what each looks like and the blocks that make it, and
// what a stadium needs. behaviors.json is live data the bots rewrite, so
// cityStyle or its name, cities or stadium can be missing: a missing
// name keeps the walled medieval persona, missing cities keep the design
// prompt as it was, and a missing stadium drops only the stadium line.

const STADIUM = /\b(stadium|soccer|football)\b/i;

// Returns how an NPC's persona names the city: in the style of
// style.name, or "a walled medieval Minecraft city" without a name.
function cityPhrase(style) {
  return style?.name
    ? `a walled Minecraft city in the style of ${style.name}`
    : "a walled medieval Minecraft city";
}

const lookLine = (name, kind) => `${name}: ${kind.look.join(", ")}; ` +
  `blocks ${kind.blocks.map((block) => `minecraft:${block}`).join(", ")}.`;

// Returns the design prompt's paragraph on the city's style for a build
// described as description: each city's look and blocks, and the
// stadium's too when there is one and description names a stadium,
// soccer or football. Returns "" without a name or without cities.
function designStyle(style, description) {
  const cities = Object.entries(style?.cities ?? {});
  if (!style?.name || !cities.length) return "";
  const lines = cities.map(([name, kind]) => lookLine(name, kind));
  if (style.stadium && STADIUM.test(description)) {
    lines.push(lookLine("A stadium", style.stadium));
  }
  return ` CITY STYLE: the city mixes ${style.name}. Pick the one that ` +
    "suits this build best, use its blocks and add one or two of its " +
    `details.\n${lines.join("\n")}`;
}

module.exports = { cityPhrase, designStyle };
