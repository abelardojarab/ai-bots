// Parametric Titanic-style ocean liner.
// Local coordinates: u runs along the length (0 = stern, L-1 = bow), v across the beam, y relative to the
// waterline (y = 0 is the first layer above the sea surface; negative y is the hull under water).
function shipBlocks(L = 41) {
  const B = Math.max(3, Math.round(L / 9));
  const blocks = new Map();
  const put = (u, y, v, b) => blocks.set(`${u},${y},${v}`, b);
  const bowStart = Math.floor(L * 0.78);
  const halfW = (u) => {
    if (u < 0 || u >= L) return -1;
    if (u >= bowStart) return Math.round((B * (L - 1 - u)) / (L - 1 - bowStart));
    if (u < Math.max(2, Math.floor(L * 0.05))) return B - 1;
    return B;
  };
  const widthAt = (u, y) => {
    const w = halfW(u);
    if (w < 0) return -1;
    return y < -2 ? Math.max(0, w - (-2 - y)) : w;
  };
  const inHull = (u, v, y) => Math.abs(v) <= widthAt(u, y);

  // ---- hull: red below the waterline, black topsides with portholes, white band + wooden main deck ----
  for (let u = 0; u < L; u++) {
    for (let y = -4; y <= 4; y++) {
      const w = widthAt(u, y);
      for (let v = -w; v <= w; v++) {
        const edge = y === -4 || !inHull(u - 1, v, y) || !inHull(u + 1, v, y) || !inHull(u, v - 1, y) || !inHull(u, v + 1, y);
        let b;
        if (y < 0) b = edge ? "minecraft:red_concrete" : "minecraft:dark_oak_planks";
        else if (y === 0) b = edge ? "minecraft:black_concrete" : "minecraft:spruce_planks";
        else if (y < 4) b = edge ? (y === 2 && u % 3 === 1 && halfW(u) === B ? "minecraft:glass" : "minecraft:black_concrete") : "minecraft:air";
        else b = edge ? "minecraft:white_concrete" : "minecraft:birch_planks";
        put(u, y, v, b);
      }
    }
    // deck railing
    const w = halfW(u);
    for (let v = -w; v <= w; v++) {
      if (!inHull(u - 1, v, 4) || !inHull(u + 1, v, 4) || !inHull(u, v - 1, 4) || !inHull(u, v + 1, 4)) put(u, 5, v, "minecraft:birch_fence");
    }
  }
  // lower-deck lanterns hanging under the main deck
  for (let u = 3; u < bowStart; u += 6) put(u, 3, 0, "minecraft:lantern[hanging=true]");

  // ---- superstructure: two white decks with windows ----
  const uS = Math.floor(L * 0.18), uE = Math.floor(L * 0.74), sw = Math.max(1, B - 2);
  for (let u = uS; u <= uE; u++) {
    for (let v = -sw; v <= sw; v++) {
      for (let y = 5; y <= 7; y++) {
        const wall = u === uS || u === uE || Math.abs(v) === sw;
        put(u, y, v, wall ? (y === 6 && (u % 2 === 0 || u === uE) ? "minecraft:glass" : "minecraft:white_concrete") : "minecraft:air");
      }
      put(u, 8, v, "minecraft:birch_planks");
    }
  }
  const uS2 = Math.floor(L * 0.26), uE2 = Math.floor(L * 0.66), sw2 = Math.max(1, sw - 1);
  for (let u = uS2; u <= uE2; u++) {
    for (let v = -sw2; v <= sw2; v++) {
      for (let y = 9; y <= 10; y++) {
        const wall = u === uS2 || u === uE2 || Math.abs(v) === sw2;
        put(u, y, v, wall ? (y === 10 && u % 2 === 1 ? "minecraft:glass" : "minecraft:white_concrete") : "minecraft:air");
      }
      put(u, 11, v, "minecraft:white_concrete");
    }
  }
  // lifeboats along the first roof, lanterns inside the saloons
  if (sw > sw2) for (let u = uS + 1; u < uE; u += 4) { put(u, 9, sw, "minecraft:oak_slab"); put(u, 9, -sw, "minecraft:oak_slab"); }
  for (let u = uS + 3; u < uE; u += 6) put(u, 7, 0, "minecraft:lantern[hanging=true]");
  // front of the superstructure: the bridge
  for (let v = -sw; v <= sw; v++) put(uE, 9, v, "minecraft:white_concrete");
  for (let v = -sw + 1; v <= sw - 1; v++) put(uE, 10, v, "minecraft:glass");

  // ---- four buff funnels with black tops ----
  const H = Math.max(6, Math.round(L * 0.28));
  const step = Math.max(3, Math.floor((uE2 - uS2 + 1) / 4));
  const start = uS2 + Math.floor((uE2 - uS2 + 1 - (3 * step + 2)) / 2);
  for (let i = 0; i < 4; i++) {
    const f = start + i * step;
    for (let y = 12; y < 12 + H; y++) {
      const top = y >= 12 + H - 2;
      for (let du = 0; du <= 1; du++) for (let v = -1; v <= 1; v++) put(f + du, y, v, top ? "minecraft:black_concrete" : "minecraft:orange_terracotta");
    }
  }

  // ---- two masts with a wireless aerial strung between them ----
  const mastTop = 5 + Math.round(L * 0.62);
  const mastA = Math.max(2, Math.floor(L * 0.1)), mastB = Math.min(L - 3, Math.floor(L * 0.86));
  for (const m of [mastA, mastB]) {
    for (let y = 5; y <= mastTop; y++) put(m, y, 0, "minecraft:spruce_fence");
    put(m, mastTop + 1, 0, "minecraft:lantern");
  }
  for (let u = mastA + 1; u < mastB; u++) put(u, mastTop - 1, 0, "minecraft:iron_chain[axis=U]");

  // deck lanterns on the open bow and stern decks
  for (let u = uE + 2; u < mastB; u += 3) put(u, 5, 0, "minecraft:lantern");
  for (let u = mastA + 2; u < uS; u += 3) put(u, 5, 0, "minecraft:lantern");

  return { L, B, blocks };
}

// Rotate into world-relative offsets. axis "x": u runs along +x (dir 1) or -x (dir -1); axis "z" likewise.
function shipOffsets(L, axis = "x", dir = 1) {
  const { blocks, B } = shipBlocks(L);
  const list = [];
  for (const [k, block] of blocks) {
    if (block === "minecraft:air") continue;
    const [u, y, v] = k.split(",").map(Number);
    const x = axis === "x" ? dir * u : v;
    const z = axis === "x" ? v : dir * u;
    list.push({ x, y, z, block: block.replace("axis=U", `axis=${axis}`) });
  }
  return { list, B };
}

module.exports = { shipBlocks, shipOffsets };

// CLI: node ship.js <length> <originX> <originY> <originZ> <axis x|z> <dir 1|-1>  -> rcon setblock lines
if (require.main === module) {
  const [L, ox, oy, oz, axis, dir] = process.argv.slice(2);
  const { list } = shipOffsets(Number(L), axis, Number(dir));
  list.sort((a, b) => a.y - b.y);
  for (const b of list) console.log(`setblock ${Number(ox) + b.x} ${Number(oy) + b.y} ${Number(oz) + b.z} ${b.block}`);
}
