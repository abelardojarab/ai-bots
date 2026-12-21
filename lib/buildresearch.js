// The mayor's build research (config/behaviors.json "buildResearch"):
// every few hours the mayor looks up how other players build one kind
// of the city's buildings in one of the city's styles, compares those
// builds with ours and proposes a few upgrades. Each look is kept as a
// note in build_research.json (local data). Leave the key unset until a
// bot action can change a building that exists: an approved upgrade would
// now go up beside it, if at all.
const path = require("path");
const { log, readJSON, writeJSON, chatLLM, webSearch, webFetch } =
  require("./core");
const { designStyle } = require("./citystyle");

const FILE = path.join(__dirname, "..", "build_research.json");
const KEEP = 40;          // notes kept, newest last
const PAGES = 2;          // search results read in full
const PAGE_CHARS = 2500;  // read of each of them

// Fills note's sources, compare and upgrades (at most limit) from the
// web and the model. Throws when the search fails or finds nothing (the
// model would make up what other players built), when the model fails
// or its reply holds no JSON, or when the JSON has no list of upgrades.
async function look(llm, note, style, place, known, limit) {
  const found = await webSearch(note.query, 5);
  if (!found.results.length) throw new Error("the search found nothing");
  const pages = [];
  for (const result of found.results.slice(0, PAGES)) {
    note.sources.push(result.url);
    pages.push(`--- ${result.title} (${result.url})\n` +
      await webFetch(result.url, PAGE_CHARS));
  }
  const raw = await chatLLM(llm,
    "You are the mayor of a family Minecraft town. Compare one of the " +
    "town's buildings with builds and tutorials by other players and " +
    "the real buildings they copy, and suggest upgrades that make ours " +
    `look more like the real thing.${designStyle(style, note.kind)}\n` +
    'Output ONLY JSON: {"compare": "<1-2 sentences: how ours differs>"' +
    ', "upgrades": [{"task": "<one concrete upgrade of the ' +
    `${note.place}: what to add or change, with block ids>", "why": ` +
    `"<what it copies, from which source>"}]}, at most ${limit} ` +
    "upgrades.",
    `Our ${note.kind}, the ${note.place}: ${place.desc}\n` +
    `What the town knows about such builds: ${known(note.kind) ||
      "nothing yet"}\nWhat other players found:\n` +
    found.results.map((result) => `- ${result.title}: ${result.snippet}`)
      .join("\n") +
    `\n\n${pages.join("\n\n")}`, { maxTokens: 1200, timeoutMs: 120000 });
  // the JSON object, without any prose or code fence around it
  const plan = JSON.parse(raw.slice(raw.indexOf("{"),
    raw.lastIndexOf("}") + 1));
  note.compare = String(plan.compare ?? "").slice(0, 300);
  note.upgrades = plan.upgrades
    .filter((upgrade) => String(upgrade?.task ?? "").trim())
    .slice(0, limit).map((upgrade) => ({
      task: String(upgrade.task).trim().slice(0, 180),
      why: `compared with builds online: ${String(upgrade.why ?? "")}`
        .slice(0, 120),
    }));
}

class BuildResearch {
  constructor(file = FILE) {
    this.file = file;
    this.data = readJSON(file, { notes: [] });
  }

  // Returns the upgrades ({ task, why, x, z, change }), at most limit,
  // proposed for one of config.targets ({ place, kind }) whose place is in
  // places. change: true, as each alters a building that exists, which
  // the player approves (lib/approval.js).
  // Returns [] and looks at nothing when limit is not positive, config
  // lacks a positive everyHours or a list of targets, the style has no
  // cities, the last look is less than everyHours old, or no target's
  // place is known.
  // Returns [] after a look that failed (see look()); that look is still
  // noted, so it is not retried sooner.
  async turn(llm, { config, style, places, known, limit }) {
    const cities = Object.keys(style?.cities ?? {});
    const hours = config?.everyHours;
    if (!(limit > 0) || !(hours > 0) || !Array.isArray(config.targets) ||
      !cities.length) {
      return [];
    }
    const last = this.data.notes.at(-1);
    if (last && Date.now() - Date.parse(last.at) < hours * 3600000) {
      return [];
    }
    const targets = config.targets.filter((target) => places[target.place]);
    // a mistyped or renamed place is said, not skipped in silence
    const lost = config.targets.filter((target) => !places[target.place]);
    if (lost.length) {
      log("research", "no such place for build research: "
        + lost.map((target) => target.place).join(", "));
    }
    if (!targets.length) return [];
    // the place looked at longest ago (never: first)
    const lastLook = (target) => this.data.notes
      .findLast((note) => note.place === target.place);
    const lookedAt = (target) => lastLook(target)?.at ?? "";
    const target = targets.reduce((oldest, candidate) =>
      (lookedAt(candidate) < lookedAt(oldest) ? candidate : oldest));
    // the city after the one this place was last looked at in (after the
    // last look's for a place never looked at), so each place goes round
    // every city; the first after none, or after a city the style no
    // longer has
    const after = lastLook(target)?.city ?? last?.city;
    const city = cities[(cities.indexOf(after) + 1) % cities.length];
    const note = { at: new Date().toISOString(), place: target.place,
      kind: target.kind, city,
      query: `minecraft ${city} style ${target.kind} build tutorial`,
      sources: [], compare: "", upgrades: [] };
    try {
      await look(llm, note, style, places[target.place], known, limit);
    } catch (error) {
      note.error = error.message;
    }
    log("research", `build research on ${target.place} (${city}): ` +
      (note.error ? `failed: ${note.error}` :
        `${note.upgrades.length} upgrade(s)`));
    this.data.notes = [...this.data.notes, note].slice(-KEEP);
    writeJSON(this.file, this.data);
    const { x, z } = places[target.place];
    return note.upgrades.map((upgrade) => ({ ...upgrade, x, z,
      change: true }));
  }
}

module.exports = { BuildResearch };
