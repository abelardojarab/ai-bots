// The storehouse's supplies (lib/stock.js): the stock keeper counts them and
// tells the mayor, the mayor sends NPCs for what is short, and they get it.
const { log } = require("../core");
const { getContext } = require("../context");
const { fishedLately } = require("./chores");

const PER_BLOCK = 9;    // items in a storage block
const JOBS = 3;         // jobs the mayor gives out at a time
// the chores that bring a supply, by their name in stockLevels
const GATHER = { milk: (npc) => npc.milkCows(),
  eggs: (npc) => npc.collectProduce("eggs"),
  honey: (npc) => npc.collectProduce("honey"),
  shear: (npc) => npc.shearSheep(), farm: (npc) => npc.farmCare(),
  bake: (npc) => npc.bake(), fish: (npc) => npc.goFishing() };

const stockKeeperMethods = {
  // The stock keeper counts the supplies and tells the mayor when a job can
  // refill what is short. Returns the report.
  async keepStock() {
    this.busy = { label: "counting the storehouse's supplies" };
    const { inventory, stock, team, behaviors } = getContext(this);
    await inventory.refresh();
    const report = stock.text();
    if (stock.jobs().length) {
      team.get(behaviors.roles.mayor)?.enqueue({ type: "supplies" });
    }
    team.addWork({ by: this.name, type: "stock", label: report,
      status: "done" });
    return report;
  },

  // The mayor sends helpers for what is short, as the adviser drafts it
  // (delegate.js), or else those with the least to do. A job that somebody
  // has already is not given again. Returns whom it sent.
  async assignSupplies() {
    this.busy = { label: "sending helpers for supplies" };
    const { stock, team, state } = getContext(this);
    const helpers = team.online().filter((npc) => !npc.cfg.paid);
    const tasks = (npc) => [npc.current, ...npc.queue].filter(Boolean);
    const taken = new Set(helpers.flatMap(tasks)
      .filter(({ type }) => type === "refill").map(({ job }) => job));
    if (fishedLately(state)) taken.add("fish");
    const jobs = stock.jobs().filter(({ job }) => !taken.has(job))
      .slice(0, JOBS);
    if (!jobs.length || !helpers.length) return "no supply job to give";
    const plan = await this.planHelpers("The storehouse runs out of supplies.",
      jobs.map(({ job, items }) => `${job}, for ${items.join(", ")}`),
      helpers);
    const sent = jobs.map(({ job, items }, index) => {
      const npc = helpers.find(({ name }) => name === plan.assign?.[index + 1])
        ?? [...helpers].sort((one, two) =>
          tasks(one).length - tasks(two).length)[0];
      npc.enqueue({ type: "refill", job, duty: true });
      return `${npc.name}: ${job} for ${items.join(", ")}`;
    });
    stock.sent = sent.join("; ");
    log(this.name, "supplies:", stock.sent);
    team.addWork({ by: this.name, type: "supplies", status: "done",
      label: `sent for supplies: ${stock.sent}` });
    return stock.sent;
  },

  // Does one of the jobs that refill supplies. Returns what it did.
  async refill({ job }) {
    const { inventory, team, state } = getContext(this);
    // it may have waited in the queue since it was given
    if (job === "fish" && fishedLately(state)) return "fish: just caught";
    this.busy = { label: `refilling supplies: ${job}` };
    const did = job === "metals" ? await this.refillMetals()
      : await GATHER[job](this) ?? "done";
    if (this.cancel) return "stopped";
    await inventory.refresh();
    const label = `${job}: ${did}`;
    team.addWork({ by: this.name, type: "refill", label, status: "done" });
    return label;
  },

  // Refills coal and metals: from storage blocks and raw metal, and from the
  // mine what these do not cover. Returns what it did.
  async refillMetals() {
    const { inventory, stock } = getContext(this);
    const did = await this.refine();
    // raw metal in store is smelted later, not mined
    const wanted = stock.shortages().filter(({ metal, ore, count, least }) =>
      ore && count + (metal ? inventory.count(ore) : 0) < least)
      .map(({ ore }) => ore);
    if (wanted.length && !this.cancel) {
      did.push(await this.mineTrip({ level: "upper", wanted }));
      did.push(...await this.refine());
    }
    return did.join("; ");
  },

  // Unpacks the storage blocks and smelts the raw metal of what is short.
  // Returns what it did, as a list.
  async refine() {
    const { inventory, stock } = getContext(this);
    await inventory.refresh();
    const did = [], short = stock.shortages();
    // the coal first: smelting needs it
    const work = [...short.filter(({ block }) => block)
      .map((one) => () => this.unpackBlocks(one)),
    ...short.filter(({ metal }) => metal)
      .map(({ metal }) => () => this.smeltOre(metal))];
    for (const step of work) {
      if (this.cancel) break;
      did.push(await step());
    }
    await inventory.refresh();
    return did.filter(Boolean);
  },

  // Unpacks as many of a supply's storage blocks as it is short of. Blocks
  // whose items find no room go back whole; of one that fits in part, the
  // rest is lost. Returns what it did, or null without blocks or room.
  async unpackBlocks({ item, block, count, least }) {
    const { inventory } = getContext(this);
    const blocks = Math.min(inventory.count(block),
      Math.ceil((least - count) / PER_BLOCK));
    if (!blocks) return null;
    const { taken } = await inventory.withdraw(block, blocks);
    if (!taken) return null;
    const put = await inventory.deposit(item, taken * PER_BLOCK);
    const left = Math.floor((taken * PER_BLOCK - put) / PER_BLOCK);
    if (left) await inventory.deposit(block, left);
    return put ? `unpacked ${put} ${item}` : null;
  },
};

module.exports = { stockKeeperMethods, GATHER };
