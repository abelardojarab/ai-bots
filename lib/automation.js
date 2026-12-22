// The production dashboard for the mayor's review: which machines the town
// already runs, which villagers trade, which chores the bots did by hand in
// the last day, and the gaps a machine, a golem or a villager could fill so
// the bots are free for work only they can do. It reads only records the
// town already keeps (places, finished projects, villagers, the work log).

const DAY_MS = 24 * 3600000;
// a chore done by hand at least this often in a day is worth a machine
const MIN_CHORES = 5;
// the most-done chores the report names
const TOP_CHORES = 5;
// villagers an iron golem farm needs
const GOLEM_FARM_VILLAGERS = 3;

// what each machine is called in a place's name or sign, or a project label
const MACHINES = [
  { key: "iron", name: "iron golem farm",
    find: /\b(iron )?golem farm|\biron farm/i },
  { key: "sorter", name: "copper golem sorter",
    find: /copper golems?\b|item sorter/i },
  { key: "crops", name: "auto crop farm",
    find: /\bauto(matic)?[- ]?(crop |wheat )?farm/i },
  { key: "smelter", name: "auto smelter",
    find: /\bauto(matic)?[- ]?(smelt|smok|furnace)|super ?smelter/i },
  { key: "cane", name: "sugar cane piston farm",
    find: /(sugar )?cane farm|piston farm/i },
];
// the work-log types a machine takes over ("mining" is the trip's own
// record; the ledger's "mine" entry for the same trip is left out)
const CHORES = { farm: "crops", garden: "crops", mining: "iron" };

// Returns the machines found by key: the names of the places and finished
// projects that look like one, each name once. A project stopped halfway
// is no machine.
function machinesFound(places, projects) {
  const where = [
    ...Object.entries(places)
      .map(([name, place]) => [name, `${name} ${place.desc ?? ""}`]),
    ...projects.filter((project) => project.status === "done"
      && !project.stopped)
      .map((project) => [project.label, project.label]),
  ];
  const found = {};
  for (const machine of MACHINES) {
    found[machine.key] = [...new Set(where
      .filter(([, text]) => machine.find.test(text)).map(([name]) => name))];
  }
  return found;
}

// Returns how often each work-log type was done in the day before now.
function choresToday(work, now) {
  const counts = {};
  for (const entry of work) {
    if (entry.status !== "done" || !(entry.started > now - DAY_MS)) continue;
    counts[entry.type] = (counts[entry.type] ?? 0) + 1;
  }
  return counts;
}

// Returns the gaps, most-done chore first, then the villager-based ones
// and the copper golem sorter. A chore whose machine exists gives none:
// the scheduler sends the bots on its rounds either way.
function gapsOf(found, chores, villagers) {
  const nameOf = (key) => MACHINES.find((machine) => machine.key === key).name;
  const gaps = [];
  const hand = Object.entries(chores)
    .filter(([type, count]) => CHORES[type] && count >= MIN_CHORES)
    .sort(([, left], [, right]) => right - left);
  for (const [type, count] of hand) {
    const key = CHORES[type];
    if (found[key].length) continue;
    gaps.push(`bots did "${type}" by hand ${count} times today; ` +
      `no ${nameOf(key)}`);
  }
  const farmers = villagers
    .filter((villager) => villager.profession === "farmer").length;
  if (farmers && !found.crops.length) {
    gaps.push(`${farmers} villager farmers but no auto crop farm for them`);
  }
  if (villagers.length >= GOLEM_FARM_VILLAGERS && !found.iron.length) {
    gaps.push(`no iron golem farm (${villagers.length} villagers to run one)`);
  }
  if (!found.sorter.length) gaps.push("no copper golem sorter");
  return gaps;
}

// Returns { text, gaps } for review(): text is one compact line of what
// was built (whether it works is not known) and the chores the bots did
// most by hand; gaps lists what a machine, golem or villager could take
// over, worst first. Empty inputs
// give no machines, no traders and only the copper golem gap.
function automationReport({ places, projects, villagers, work, now }) {
  const found = machinesFound(places, projects);
  const chores = choresToday(work, now);
  const gaps = gapsOf(found, chores, villagers);
  const have = MACHINES.filter((machine) => found[machine.key].length)
    .map((machine) => `${machine.name} (${found[machine.key].join(", ")})`);
  const none = MACHINES.filter((machine) => !found[machine.key].length)
    .map((machine) => machine.name);
  const traders = {};
  for (const { profession } of villagers) {
    if (!profession || /^(none|nitwit)$/.test(profession)) continue;
    traders[profession] = (traders[profession] ?? 0) + 1;
  }
  const list = (counts, limit) => Object.entries(counts)
    .sort(([, left], [, right]) => right - left).slice(0, limit)
    .map(([what, count]) => `${count} ${what}`).join(", ");
  const text = `machines built (not checked): ${have.join("; ") || "none"}` +
    `${none.length ? `; missing: ${none.join(", ")}` : ""}. ` +
    `Villager traders: ${list(traders) || "none"}. ` +
    "Done by hand in the last day: " +
    `${list(chores, TOP_CHORES) || "nothing"}.`;
  return { text, gaps };
}

// Returns whether text names one of MACHINES.
const namesMachine = (text) => MACHINES.some(({ find }) => find.test(text));

// words after which a task says where to build, not what; not as a part of
// a word with hyphens ("side-by-side")
const WHERE =
  /(?<![\w-])(near|beside|behind|by|at|next to|in front of)(?![\w-])/i;
const LABEL_CHARS = 40;

// Returns the one of MACHINES that task asks to build, or undefined. The
// task names what to build before it says where.
function machineToBuild(task) {
  const [what] = task.split(WHERE);
  return MACHINES.find(({ find }) => find.test(what));
}

// Returns the label of what task asks for: name, the design model's own,
// with the machine's added when task asks for one that name does not tell
// ("Iron Works" for an iron golem farm). The report knows a project by
// its label only. At most LABEL_CHARS characters.
function machineLabel(name, task) {
  const short = name.slice(0, LABEL_CHARS);
  const machine = machineToBuild(task);
  if (!machine || machine.find.test(short)) return short;
  const room = LABEL_CHARS - machine.name.length - 1;
  return `${name.slice(0, room).trim()} ${machine.name}`.trim();
}

module.exports = { automationReport, machineLabel, machineToBuild,
  namesMachine };
