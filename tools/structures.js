// Structure tool (run inside the ai-bots container: node tools/structures.js <cmd> ...). Uses a spectator "Scanner" bot.
//   analyze <x> <z> [r]            report floating parts of a structure that is already there
//   fix <x> <z> [r]                analyze and prop up the floating parts
//   place <id> <x> <z> [--water|--underground] [--name "..."]   safe placement + atlas entry
//   populate <x> <z> <village|wild> [biome]   villagers/golems/cats/animals/supplies around a site
//   seed                           add the known structures (structures.seed.json) to the atlas
const mineflayer = require("mineflayer");
const { rcon } = require("../lib/core");
const S = require("../lib/structures");

const [cmd, ...args] = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const num = (i, d) => (args[i] !== undefined && !args[i].startsWith("--") ? Number(args[i]) : d);

async function withBot(fn) {
  const bot = mineflayer.createBot({ host: process.env.PROXY_HOST ?? "viaproxy", port: +(process.env.PROXY_PORT ?? 25568), username: "Scanner", version: "26.1", auth: "offline" });
  bot.on("error", (e) => console.error("bot error", e.message));
  await new Promise((r) => bot.once("spawn", r));
  await rcon("gamemode spectator Scanner");
  try { return await fn(bot); } finally { bot.quit(); }
}
function boxAround(bot, x, z, r) {
  const y = S.siteCheck(bot, x, z, { r: Math.min(r, 48) }).y;
  return { x1: x - r, x2: x + r, z1: z - r, z2: z + r, y1: y - 24, y2: y + 64 };
}
const summary = (f) => {
  if (!f.length) return "no floating parts";
  const gaps = f.map((c) => c.gap).sort((a, b) => a - b);
  const blocks = {};
  for (const c of f) blocks[c.block] = (blocks[c.block] ?? 0) + 1;
  return `${f.length} floating columns, gap ${gaps[0]}-${gaps.at(-1)} (median ${gaps[gaps.length >> 1]}), ${Object.entries(blocks).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([b, n]) => `${b} x${n}`).join(", ")}`;
};

// villagers / golems / animals / supplies. Summons only into loaded chunks, so the area is force-loaded meanwhile.
const PROFS = ["farmer", "farmer", "librarian", "armorer", "weaponsmith", "toolsmith", "cleric", "butcher", "fletcher", "shepherd", "mason", "cartographer", "leatherworker", "fisherman"];
const ANIMALS = {
  default: ["cow", "cow", "cow", "sheep", "sheep", "sheep", "pig", "pig", "chicken", "chicken", "chicken", "horse", "horse", "rabbit"],
  savanna: ["horse", "horse", "donkey", "llama", "llama", "cow", "sheep", "sheep", "chicken", "armadillo", "armadillo"],
  jungle: ["parrot", "parrot", "ocelot", "panda", "panda", "chicken", "pig", "pig", "cow"],
  snowy: ["fox", "fox", "rabbit", "rabbit", "wolf", "sheep", "polar_bear"],
  forest: ["cow", "cow", "sheep", "sheep", "pig", "pig", "chicken", "chicken", "wolf", "fox", "horse"],
  mountain: ["goat", "goat", "goat", "llama", "llama", "sheep", "rabbit", "fox"],
  ocean: ["cat", "parrot"],
};
async function populate(bot, x, z, kind, biome = "default") {
  await S.loadArea(bot, "Scanner", x, z);
  await rcon(`forceload add ${x - 48} ${z - 48} ${x + 48} ${z + 48}`);
  await new Promise((r) => setTimeout(r, 8000));   // entities load a few seconds after their chunks
  const count = async (type, r) => +((await rcon(`execute if entity @e[type=${type},x=${x - r},y=-64,z=${z - r},dx=${2 * r},dy=400,dz=${2 * r}]`))?.match(/count: (\d+)/i)?.[1] ?? 0);
  const spot = (r) => {
    for (let t = 0; t < 30; t++) {
      const sx = x + Math.round((Math.random() * 2 - 1) * r), sz = z + Math.round((Math.random() * 2 - 1) * r);
      const s = S.surfaceY(bot, sx, sz);
      if (!/water|lava|leaves|ice/.test(s.n)) return [sx, s.y + 1, sz];
    }
    return null;
  };
  const summon = async (type, nbt, r) => { const p = spot(r); if (p) await rcon(`summon minecraft:${type} ${p[0]} ${p[1]} ${p[2]} ${nbt}`); return !!p; };
  const out = {};
  if (kind === "village") {
    const vHave = await count("villager", 96), vWant = Math.max(0, 12 - vHave);
    for (let i = 0; i < vWant; i++) await summon("villager", `{VillagerData:{profession:"minecraft:${PROFS[i % PROFS.length]}",level:1,type:"minecraft:plains"},PersistenceRequired:1b}`, 24);
    const gHave = await count("iron_golem", 96), gWant = Math.max(0, 3 - gHave);
    for (let i = 0; i < gWant; i++) await summon("iron_golem", "{PersistenceRequired:1b}", 20);
    const cHave = await count("cat", 96);
    for (let i = cHave; i < 2; i++) await summon("cat", "{PersistenceRequired:1b}", 20);
    out.villagers = `${vHave} + ${vWant}`; out.golems = `${gHave} + ${gWant}`;
    // supplies: hay for the farmers and a village storehouse barrel
    const p = spot(12);
    if (p) {
      await rcon(`fill ${p[0]} ${p[1]} ${p[2]} ${p[0] + 1} ${p[1]} ${p[2] + 1} minecraft:hay_block replace #minecraft:replaceable`);
      await rcon(`setblock ${p[0] + 2} ${p[1]} ${p[2]} minecraft:barrel[facing=up]`);
      const items = [["bread", 32], ["wheat_seeds", 32], ["iron_ingot", 12], ["coal", 32], ["torch", 32], ["emerald", 8], ["oak_log", 32], ["saddle", 1], ["lead", 2], ["book", 6]];
      for (let i = 0; i < items.length; i++) await rcon(`item replace block ${p[0] + 2} ${p[1]} ${p[2]} container.${i} with minecraft:${items[i][0]} ${items[i][1]}`);
      out.supplies = `hay + supply barrel at ${p[0] + 2} ${p[1]} ${p[2]}`;
    }
  }
  const herd = ANIMALS[biome] ?? ANIMALS.default;
  const n = kind === "village" ? 14 : 10;
  let placed = 0;
  for (let i = 0; i < n; i++) if (await summon(herd[i % herd.length], "{PersistenceRequired:1b}", kind === "village" ? 40 : 28)) placed++;
  out.animals = `+${placed} (${[...new Set(herd)].join(", ")})`;
  await rcon(`forceload remove ${x - 48} ${z - 48} ${x + 48} ${z + 48}`);
  return out;
}

(async () => {
  const atlas = new S.Structures(() => require("../places.json"));
  if (cmd === "analyze" || cmd === "fix") {
    const [x, z, r] = [num(0), num(1), num(2, 80)];
    const res = await withBot(async (bot) => {
      await S.loadArea(bot, "Scanner", x, z);
      const box = boxAround(bot, x, z, r);
      const f = S.analyzeFloating(bot, box);
      const line = { site: `${x} ${z}`, box: `${box.y1}..${box.y2}`, analysis: summary(f) };
      if (flag("--detail")) {
        const big = f.filter((c) => c.gap >= 6);
        const byY = {};
        for (const c of big) byY[c.y] = (byY[c.y] ?? 0) + 1;
        line.bigGaps = { count: big.length, byStructureY: byY, xs: big.length ? [Math.min(...big.map((c) => c.x)), Math.max(...big.map((c) => c.x))] : [], zs: big.length ? [Math.min(...big.map((c) => c.z)), Math.max(...big.map((c) => c.z))] : [], grounds: [...new Set(big.map((c) => c.ground))].sort((a, b) => a - b).slice(0, 12) };
      }
      if (cmd === "fix") {
        // removing a stray block can expose the one above it, so repeat until nothing floats (at most 4 passes)
        line.filled = 0; line.removed = 0;
        for (let pass = 0, cur = f; pass < 4 && cur.length; pass++) {
          const p = await S.propUp(cur);
          line.filled += p.filled; line.removed += p.removed.length;
          await new Promise((r) => setTimeout(r, 6000));
          cur = S.analyzeFloating(bot, box);
          line.after = summary(cur);
        }
      }
      return line;
    });
    console.log(JSON.stringify(res));
  } else if (cmd === "place") {
    const [id, x, z] = [args[0], num(1), num(2)];
    const res = await withBot((bot) => S.placeSafely(bot, "Scanner", id, x, z, { water: flag("--water"), underground: flag("--underground"), r: num(3, 64) }));
    if (res.ok) atlas.add({ id, x: res.site.x, y: res.site.y ?? null, z: res.site.z, name: opt("--name"), source: "placed", by: "Claude (for DaddyAbe79)" });
    console.log(JSON.stringify(res));
  } else if (cmd === "populate") {
    const [x, z, kind, biome] = [num(0), num(1), args[2], args[3]];
    console.log(JSON.stringify(await withBot((bot) => populate(bot, x, z, kind, biome))));
  } else if (cmd === "seed") {
    for (const s of require("../structures.seed.json")) atlas.add({ ...s, by: s.by ?? "Claude (for DaddyAbe79)" });
    console.log(`${atlas.all().length} structures in the atlas`);
  } else console.log("usage: analyze|fix|place|populate|seed (see top of file)");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
