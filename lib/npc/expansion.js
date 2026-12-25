// When the town runs out of building land: the bots report it, and the
// mayor decides whether the city grows into a new district (the land
// itself is in ../landoffice.js).
const { log, chatLLM } = require("../core");
const { getContext } = require("../context");

const D = new Proxy({}, { get: (_, key) => getContext()?.[key] });

// Keeps mayor's decision for district, or for none when that is null or
// undefined: the jobs that wait for land start again, or stop waiting.
// Returns how many there are.
function settle(mayor, district) {
  D.land.decide(district?.name ?? null);
  // the sweep of the list may have given one up meanwhile
  const waiting = D.todo.data.items.filter((item) => item.noLand
    && ["blocked", "abandoned"].includes(item.status));
  const change = district ? { status: "open", retries: 0 } : {};
  for (const { id } of waiting) {
    D.todo.update(id, { ...change, noLand: false },
      `${mayor}: ${district?.name ?? "no new district"}`);
  }
  return waiting.length;
}

const expansionMethods = {
  // Notes that there was no plot for what, and has the mayor decide when
  // that happened too often.
  askForLand(what) {
    const { land, team, behaviors } = getContext(this);
    if (!land.refused(this.name, what)) return;
    const mayor = team.get(behaviors.roles?.mayor);
    if (!mayor?.bot?.entity) return; // the next refusal asks again
    land.deciding = true;
    mayor.enqueue({ type: "expand", duty: true });
  },

  // The mayor's decision (task "expand"): adds one of the districts on
  // offer, or none. Jobs that wait for land start again when one is added.
  async expandCity() {
    const { land } = D;
    land.deciding = true;
    this.busy = { label: "deciding whether the city needs more land" };
    try {
      const offers = await land.offers();
      const count = `${D.state.land.refusals.length} refusals`;
      if (!offers.length) {
        log(this.name, `land: no district left, ${count}`);
        settle(this.name, null);
        await this.say("Our bots find no free plots any more, and I have no "
          + "district left to open. Please tell us where the city may grow.");
        return "no district left to open";
      }
      const refusals = D.state.land.refusals.slice(-10)
        .map(({ by, what }) => `${by}: ${what}`);
      const raw = await chatLLM(this.cfg.llm,
        `You are ${this.name}, the mayor of a Minecraft town. Your builders `
        + "found no free plot in the city. Decide whether the city grows "
        + "into one of the districts on offer. Grow when the refused builds "
        + "are worth having; prefer land that is near and has a large free "
        + "plot (largest is its side; null means nobody has seen it yet). "
        + "Do not grow for builds the town does not need. Output ONLY "
        + 'JSON: {"district": "<name, or none>", "why": "<one short '
        + 'friendly sentence for the players>"}',
        JSON.stringify({ refusals, districts: offers }),
        { maxTokens: 800, timeoutMs: 90000 });
      const { district, why = "" } = JSON.parse(
        raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
      const chosen = offers.find(({ name }) => name === district);
      const jobs = settle(this.name, chosen);
      log(this.name, `land: ${chosen?.name ?? "no new district"}, ${count}, `
        + `${jobs} jobs waiting, offered `
        + `${offers.map(({ name, largest }) => `${name} ${largest}`)}: ${why}`);
      if (!chosen) {
        await this.say(`The city keeps its size for now. ${why}`);
        return "the city keeps its size";
      }
      D.works.requestRemap();
      await this.say(`The city grows: the ${chosen.name} is now building `
        + `land. ${why}`);
      return `opened the ${chosen.name}, ${jobs} jobs go on`;
    } finally {
      land.deciding = false;
    }
  },
};

module.exports = { expansionMethods };
