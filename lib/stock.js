// The storehouse's supplies that the town must not run out of, with the
// least there should be of each (stockLevels in config/behaviors.json). The
// stock keeper reports them to the mayor, who sends NPCs to refill them
// (lib/npc/stockkeeper.js).
class Stock {
  constructor(context) {
    this.D = context;
  }

  // Returns the supplies below their least, the emptiest first, each as
  // { item, count, least, ...the rest of its settings }.
  shortages() {
    return Object.entries(this.D.behaviors.stockLevels ?? {})
      .map(([item, level]) =>
        ({ item, count: this.D.inventory.count(item), ...level }))
      .filter(({ count, least }) => count < least)
      .sort((one, two) =>
        one.count / one.least - two.count / two.least);
  }

  // Returns the jobs that refill the shortages, the most urgent first, each
  // as { job, items }: "metals" for what is mined, smelted or unpacked, or a
  // chore. A supply that no job brings is in none.
  jobs() {
    const jobs = new Map();
    for (const { item, ore, metal, block, chore } of this.shortages()) {
      const job = ore || metal || block ? "metals" : chore;
      if (job) jobs.set(job, [...jobs.get(job) ?? [], item]);
    }
    return [...jobs].map(([job, items]) => ({ job, items }));
  }

  // Returns what is short, for the prompts.
  text() {
    const short = this.shortages().map(({ item, count, least }) =>
      `${item} ${count} of ${least}`);
    return short.length ? `Running out in the storehouse: ${short.join(", ")}`
      : "No supply is running out";
  }
}

module.exports = { Stock };
