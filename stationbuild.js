const { rcon } = require("./lib/core");
const fs = require("fs");
const S = [
  { name: "north station", stop: [[-37,74,-9],[-35,74,-9]], button: [-36,74,-8], chest: [-39,74,-7], dispenser: [-38,74,-8], facing: "north" },
  { name: "west station", stop: [[-71,74,17],[-71,74,19]], button: [-70,74,18], chest: [-70,74,21], dispenser: [-70,74,16], facing: "west" },
  { name: "east station", stop: [[45,74,37],[45,74,39]], button: [44,74,38], chest: [44,74,41], dispenser: [44,74,36], facing: "east" },
  { name: "south station", stop: [[-11,74,193],[-9,74,193]], button: [-10,74,192], chest: [-13,74,191], dispenser: [-12,74,192], facing: "south" },
  { name: "mansion station", stop: [[-113,74,97],[-111,74,97]], button: [-112,74,98], chest: [-115,74,99], dispenser: [-114,74,98], facing: "north" },
  { name: "stadium station", stop: [[45,74,164],[45,74,166]], button: [44,74,165], chest: [43,74,162], dispenser: [44,74,163], facing: "east" },
];
(async () => {
  for (const s of S) {
    const [x, y, z] = s.dispenser;
    const air = /passed/.test(await rcon(`execute if block ${x} ${y} ${z} minecraft:air`) ?? "") && /passed/.test(await rcon(`execute if block ${x} ${y + 1} ${z} minecraft:air`) ?? "");
    const hasD = /passed/.test(await rcon(`execute if block ${x} ${y} ${z} minecraft:dispenser`) ?? "");
    if (!air && !hasD) { console.log(s.name, "dispenser spot blocked:", await rcon(`data get block ${x} ${y} ${z}`)); continue; }
    await rcon(`setblock ${x} ${y} ${z} minecraft:dispenser[facing=${s.facing}]`);
    await rcon(`setblock ${x} ${y + 1} ${z} minecraft:stone_button[face=floor]`);
    for (let i = 0; i < 9; i++) await rcon(`item replace block ${x} ${y} ${z} container.${i} with minecraft:minecart 1`);
    for (let i = 0; i < 8; i++) await rcon(`item replace block ${s.chest.join(" ")} container.${i} with minecraft:minecart 1`);
    console.log(s.name, "dispenser + 9 carts, chest topped to 8");
  }
  const b = JSON.parse(fs.readFileSync("config/behaviors.json", "utf8"));
  b.stationCarts = S;
  fs.writeFileSync("config/behaviors.json", JSON.stringify(b, null, 2));
  process.exit(0);
})();
