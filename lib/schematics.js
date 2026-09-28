// Ready-made structures from the internet (Planet Minecraft, minecraft-schematics.com) or from a Bedrock app
// (.mcstructure exported from an iPad add-on), turned into the team's own blueprint format so any NPC can build them.
//  - find(): browse the sites through Firecrawl (their pages sit behind Cloudflare / a login, so a plain fetch gets 403)
//    and return candidate projects with links; the file itself is downloaded by a person and dropped in the inbox
//  - importFile(): .schem (Sponge v1-3), .schematic (old MCEdit ids), .litematic, .nbt (vanilla structure) and
//    .mcstructure (Bedrock) -> blueprints/imported/<name>.mcfunction + <name>.json (source, size, floor plan check)
//  - importUrl(): same for a direct download link (GitHub, Dropbox, a personal site...)
// Bot-built blueprints still go through the usual build path (site search, claims, undo), see construction.js.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const nbt = require("prismarine-nbt");
const floorplan = require("./floorplan");

const ROOT = path.join(__dirname, "..");
const INBOX = path.join(ROOT, "schematics", "inbox");
const DONE = path.join(ROOT, "schematics", "imported");
const OUT = path.join(ROOT, "blueprints", "imported");
const MAX_DIM = 48, MAX_BLOCKS = 15000;
const EXT = /\.(schem|schematic|litematic|nbt|mcstructure)$/i;
const BANNED = /^(tnt|lava|fire|soul_fire|water|bubble_column|command_block|chain_command_block|repeating_command_block|structure_block|structure_void|jigsaw|barrier|bedrock|end_portal|end_portal_frame|nether_portal|spawner|trial_spawner|vault|end_gateway|respawn_anchor|light|moving_piston|piston_head|air|cave_air|void_air)$/;
const slug = (s) => String(s).toLowerCase().replace(/\.[a-z]+$/, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40);

// ---------- format readers: all return { size: [x,y,z], blocks: [{x,y,z,block}] } with block = "minecraft:id[k=v,...]" ----------
const state = (name, props) => {
  const n = String(name).includes(":") ? String(name) : `minecraft:${name}`;
  const p = Object.entries(props ?? {}).filter(([k]) => k !== "waterlogged").map(([k, v]) => `${k}=${v}`);
  return n + (p.length ? `[${p.join(",")}]` : "");
};
function varints(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length;) {
    let v = 0, shift = 0, b;
    do { b = bytes[i++] & 0xff; v |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80);
    out.push(v);
  }
  return out;
}
function readSponge(root) {
  const s = root.Schematic ?? root;
  const W = s.Width, H = s.Height, L = s.Length;
  const pal = s.Blocks?.Palette ?? s.Palette, data = s.Blocks?.Data ?? s.BlockData;
  if (!pal || !data) throw new Error("not a Sponge schematic (no palette)");
  const byIdx = [];
  for (const [k, v] of Object.entries(pal)) byIdx[v] = k;
  const ids = varints(data), blocks = [];
  for (let i = 0; i < ids.length; i++) {
    const x = i % W, z = Math.floor(i / W) % L, y = Math.floor(i / (W * L));
    blocks.push({ x, y, z, block: byIdx[ids[i]].includes(":") ? byIdx[ids[i]] : `minecraft:${byIdx[ids[i]]}` });
  }
  return { size: [W, H, L], blocks };
}
function readLegacy(root) {
  const legacy = require("minecraft-data/minecraft-data/data/pc/common/legacy.json").blocks;
  const W = root.Width, H = root.Height, L = root.Length;
  const ids = root.Blocks, data = root.Data, add = root.AddBlocks, blocks = [];
  for (let i = 0; i < ids.length; i++) {
    let id = ids[i] & 0xff;
    if (add) id |= ((add[i >> 1] >> ((i & 1) ? 0 : 4)) & 0xf) << 8;
    const meta = data[i] & 0xf;
    const name = legacy[`${id}:${meta}`] ?? legacy[`${id}:0`];
    if (!name) continue;
    blocks.push({ x: i % W, z: Math.floor(i / W) % L, y: Math.floor(i / (W * L)), block: name });
  }
  return { size: [W, H, L], blocks };
}
function readStructure(root) {
  const pal = root.palette ?? root.palettes?.[0];
  if (!pal || !root.blocks) throw new Error("not a structure file");
  return { size: root.size, blocks: root.blocks.map((b) => ({ x: b.pos[0], y: b.pos[1], z: b.pos[2], block: state(pal[b.state].Name, pal[b.state].Properties) })) };
}
function readLitematic(root) {
  const blocks = [];
  let size = [0, 0, 0];
  const regions = Object.values(root.Regions ?? {});
  // put all regions in one frame
  const mins = regions.map((r) => [0, 1, 2].map((i) => Math.min(r.Position[["x", "y", "z"][i]], r.Position[["x", "y", "z"][i]] + r.Size[["x", "y", "z"][i]] + (r.Size[["x", "y", "z"][i]] < 0 ? 1 : 0))));
  const g = [0, 1, 2].map((i) => Math.min(...mins.map((m) => m[i])));
  regions.forEach((r, ri) => {
    const sx = Math.abs(r.Size.x), sy = Math.abs(r.Size.y), sz = Math.abs(r.Size.z);
    const pal = r.BlockStatePalette, bits = Math.max(2, Math.ceil(Math.log2(pal.length)));
    const longs = r.BlockStates.map(([hi, lo]) => (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0));
    const mask = (1n << BigInt(bits)) - 1n;
    for (let i = 0; i < sx * sy * sz; i++) {
      const bit = BigInt(i * bits), li = Number(bit >> 6n), off = bit & 63n;
      let v = longs[li] >> off;
      if (off + BigInt(bits) > 64n) v |= longs[li + 1] << (64n - off);
      const p = pal[Number(v & mask)];
      const x = i % sx, z = Math.floor(i / sx) % sz, y = Math.floor(i / (sx * sz));
      blocks.push({ x: x + mins[ri][0] - g[0], y: y + mins[ri][1] - g[1], z: z + mins[ri][2] - g[2], block: state(p.Name, p.Properties) });
    }
    size = [Math.max(size[0], sx + mins[ri][0] - g[0]), Math.max(size[1], sy + mins[ri][1] - g[1]), Math.max(size[2], sz + mins[ri][2] - g[2])];
  });
  return { size, blocks };
}
// Bedrock .mcstructure: little-endian NBT, ZYX order, Bedrock block names -> Java through minecraft-data's mapping
let peMap = null;
function peToJava(name, states) {
  if (!peMap) {
    peMap = new Map();
    const dir = path.dirname(require.resolve("minecraft-data/minecraft-data/data/bedrock/1.19.1/blockMappings.json"));
    for (const m of require(path.join(dir, "blockMappings.json"))) {
      const k = m.pe.name, list = peMap.get(k) ?? [];
      list.push(m); peMap.set(k, list);
    }
  }
  const bare = String(name).replace(/^minecraft:/, "");
  const list = peMap.get(bare);
  if (!list) return `minecraft:${bare}`; // same name in Java for most newer blocks
  const same = (a, b) => Object.entries(a).every(([k, v]) => String(b?.[k]) === String(v));
  const hit = list.find((m) => same(m.pe.states, states)) ?? list.find((m) => Object.keys(m.pe.states).length === 0) ?? list[0];
  return state(hit.pc.name, hit.pc.states);
}
function readMcstructure(root) {
  const [X, Y, Z] = root.size;
  const layer = root.structure.block_indices[0];
  const pal = root.structure.palette.default.block_palette;
  const names = pal.map((p) => peToJava(p.name, p.states ?? {}));
  const blocks = [];
  for (let i = 0; i < layer.length; i++) {
    if (layer[i] < 0) continue;
    const z = i % Z, y = Math.floor(i / Z) % Y, x = Math.floor(i / (Y * Z));
    blocks.push({ x, y, z, block: names[layer[i]] });
  }
  return { size: [X, Y, Z], blocks };
}

async function parseBuffer(buf, ext) {
  let data = buf;
  if (data[0] === 0x1f && data[1] === 0x8b) data = zlib.gunzipSync(data);
  const fmt = ext === ".mcstructure" ? "little" : "big";
  const { parsed } = await nbt.parse(data, fmt);
  const root = nbt.simplify(parsed);
  if (ext === ".litematic" || root.Regions) return readLitematic(root);
  if (ext === ".mcstructure" || root.structure?.block_indices) return readMcstructure(root);
  if (root.Schematic || root.Palette || root.BlockData) return readSponge(root);
  if (root.Blocks && root.Data) return readLegacy(root);
  if (root.blocks && (root.palette || root.palettes)) return readStructure(root);
  throw new Error("unknown schematic format");
}

// ---------- normalize, check, write ----------
function toBlueprint({ size, blocks }) {
  if (size.some((n) => n > MAX_DIM)) throw new Error(`too big: ${size.join("x")} (max ${MAX_DIM} per side)`);
  const kept = [], dropped = {};
  for (const b of blocks) {
    const id = b.block.replace(/^minecraft:/, "").replace(/\[.*$/, "");
    if (BANNED.test(id)) { if (!/air$/.test(id)) dropped[id] = (dropped[id] ?? 0) + 1; continue; }
    kept.push(b);
  }
  if (!kept.length) throw new Error("no buildable blocks");
  if (kept.length > MAX_BLOCKS) throw new Error(`too many blocks: ${kept.length} (max ${MAX_BLOCKS})`);
  const minY = Math.min(...kept.map((b) => b.y));
  for (const b of kept) b.y -= minY;
  return { list: kept, dropped, size };
}
function checkPlan(list) {
  const cells = new Map(list.map((b) => [`${b.x},${b.y},${b.z}`, b.block]));
  // the blueprint stands on grass (y -1); people walk in from anywhere around it
  const get = (x, y, z) => cells.get(`${x},${y},${z}`) ?? (y === -1 ? "minecraft:grass_block" : "air");
  const xs = list.map((b) => b.x), ys = list.map((b) => b.y), zs = list.map((b) => b.z);
  const box = { x1: Math.min(...xs) - 2, x2: Math.max(...xs) + 2, y1: -1, y2: Math.max(...ys) + 2, z1: Math.min(...zs) - 2, z2: Math.max(...zs) + 2 };
  const rim = [];
  for (let x = box.x1; x <= box.x2; x++) rim.push({ x, y: 0, z: box.z1 }, { x, y: 0, z: box.z2 });
  for (let z = box.z1; z <= box.z2; z++) rim.push({ x: box.x1, y: 0, z }, { x: box.x2, y: 0, z });
  return floorplan.analyze(get, box, { minFloorCells: 6, entrances: rim });
}
function write(name, bp, meta) {
  fs.mkdirSync(OUT, { recursive: true });
  const lines = bp.list.map((b) => `setblock ~${b.x} ~${b.y} ~${b.z} ${b.block}`);
  fs.writeFileSync(path.join(OUT, `${name}.mcfunction`), lines.join("\n") + "\n");
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify({ name, ...meta, at: new Date().toISOString() }, null, 1));
}
async function importBuffer(buf, fileName, meta = {}) {
  const ext = (path.extname(fileName) || ".schem").toLowerCase();
  const raw = await parseBuffer(buf, ext);
  const bp = toBlueprint(raw);
  const plan = checkPlan(bp.list);
  const name = slug(meta.name || fileName);
  const info = { source: meta.source ?? fileName, format: ext.slice(1), style: meta.style ?? "village", size: bp.size, blocks: bp.list.length, dropped: bp.dropped,
    floors: plan.floors.length, floorPlan: floorplan.summary(plan), problems: plan.problems.slice(0, 10).map((p) => p.detail) };
  write(name, bp, info);
  return { name, ...info };
}
async function importFile(file, meta = {}) {
  const r = await importBuffer(fs.readFileSync(file), path.basename(file), { name: path.basename(file), ...meta });
  fs.mkdirSync(DONE, { recursive: true });
  if (file.startsWith(INBOX)) fs.renameSync(file, path.join(DONE, path.basename(file)));
  return r;
}
async function importInbox() {
  fs.mkdirSync(INBOX, { recursive: true });
  const out = [];
  for (const f of fs.readdirSync(INBOX).filter((f) => EXT.test(f))) {
    try { out.push(await importFile(path.join(INBOX, f))); } catch (e) { out.push({ name: f, error: e.message }); }
  }
  return out;
}
async function importUrl(url, meta = {}) {
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0" }, redirect: "follow", signal: AbortSignal.timeout(60000) });
  const buf = Buffer.from(await r.arrayBuffer());
  if (!r.ok || /text\/html/.test(r.headers.get("content-type") ?? "")) throw new Error(`the site answered ${r.status} with a web page instead of a file (Planet Minecraft and minecraft-schematics.com need a person to download it)`);
  if (buf.length > 8e6) throw new Error("file too big");
  const fileName = decodeURIComponent(new URL(r.url).pathname.split("/").pop() || "download.schem");
  return importBuffer(buf, EXT.test(fileName) ? fileName : `${fileName}.schem`, { source: url, name: meta.name || fileName, ...meta });
}

// Browse for candidates (village style by default). Firecrawl renders the pages; we only read titles and links.
async function find(query = "village house", limit = 8) {
  const q = encodeURIComponent(String(query || "village house").trim());
  const pages = [
    ["Planet Minecraft", `https://www.planetminecraft.com/projects/?keywords=${q}&share=schematic&order=order_popularity`, /planetminecraft\.com\/project\/[^/]+\/?$/],
    ["minecraft-schematics.com", `https://www.minecraft-schematics.com/search/?q=${q}`, /minecraft-schematics\.com\/schematic\/\d+\/?$/],
  ];
  const out = [];
  for (const [site, url, re] of pages) {
    try {
      const r = await fetch("http://firecrawl-api:3002/v2/scrape", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, formats: ["markdown", "links"], onlyMainContent: false }), signal: AbortSignal.timeout(90000) }).then((x) => x.json());
      const md = r.data?.markdown ?? "";
      const links = [...new Set((r.data?.links ?? []).filter((l) => re.test(l)))];
      for (const l of links.slice(0, limit)) {
        const title = md.match(new RegExp(`\\[([^\\]]{3,80})\\]\\(${l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)`))?.[1]?.replace(/!\[.*?\]\(.*?\)/g, "").trim();
        out.push({ site, title: title || l.split("/").filter(Boolean).pop().replace(/-/g, " "), url: l });
      }
    } catch (e) { out.push({ site, error: e.message }); }
  }
  return out;
}

function list() {
  try { return fs.readdirSync(OUT).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(OUT, f), "utf8"))); } catch { return []; }
}

module.exports = { find, importInbox, importFile, importUrl, importBuffer, parseBuffer, toBlueprint, list, INBOX, IMPORTED_DIR: OUT, varints };
