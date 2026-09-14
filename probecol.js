const { rcon } = require("./lib/core");
const cols = JSON.parse(process.env.COLS);
(async () => {
  for (const [x, z, y1, y2] of cols) {
    const out = [];
    for (let y = y1; y <= y2; y++) {
      const r = await rcon(`data get block ${x} ${y} ${z}`);
      let name = "?";

      for (const n of ["air", "light"]) if (/passed/.test(await rcon(`execute if block ${x} ${y} ${z} minecraft:${n}`) ?? "")) { name = n; break; }
      if (name === "?") {
        const s = await rcon(`execute if block ${x} ${y} ${z} #minecraft:stairs`); if (/passed/.test(s)) name = "stairs";
        else if (/passed/.test(await rcon(`execute if block ${x} ${y} ${z} #minecraft:fences`))) name = "fence";
        else if (/passed/.test(await rcon(`execute if block ${x} ${y} ${z} minecraft:water`))) name = "water";
        else name = "solid";
      }
      out.push(`${y}:${name}`);
    }
    console.log(x, z, out.join(" "));
  }
  process.exit(0);
})();
