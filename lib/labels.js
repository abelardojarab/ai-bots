// Door labels: a glowing name sign at the main door(s) of every structure and villager house.
// labels.json is the shared table; any NPC can rebuild missing or broken signs from it, and renames update it.
const path = require("path");
const { log, rcon, readJSON, writeJSON } = require("./core");

const LABELS_PATH = path.join(__dirname, "..", "labels.json");
const clean = (s) => String(s ?? "").replace(/["\\]/g, "").slice(0, 15);

class Labels {
  constructor() { this.data = readJSON(LABELS_PATH, { labels: [] }); }
  save() { writeJSON(LABELS_PATH, this.data); }
  all() { return this.data.labels; }
  forPlace(place) { return this.data.labels.filter((l) => l.place === place); }

  lines(l) {
    if (Array.isArray(l.lines)) return [...l.lines.map(clean), "", "", ""].slice(0, 4);
    const title = String(l.title);
    // split long titles over two lines (15 characters fit on a sign line)
    if (title.length <= 15) return ["", clean(title), clean(l.subtitle ?? ""), ""];
    const words = title.split(" ");
    let a = "";
    while (words.length && (a + " " + words[0]).trim().length <= 15) a = (a + " " + words.shift()).trim();
    return [clean(a), clean(words.join(" ")), clean(l.subtitle ?? ""), ""];
  }
  async place(l) {
    const block = l.kind === "wall" ? `minecraft:dark_oak_wall_sign[facing=${l.facing}]` : `minecraft:dark_oak_sign[rotation=${l.rotation ?? 0}]`;
    const has = await rcon(`execute if block ${l.x} ${l.y} ${l.z} #minecraft:all_signs`);
    let rebuilt = false;
    if (!has || !/passed/i.test(has)) {
      if (l.kind !== "wall" && l.post) await rcon(`setblock ${l.x} ${l.y - 1} ${l.z} minecraft:dark_oak_fence`);
      await rcon(`setblock ${l.x} ${l.y} ${l.z} ${block}`);
      rebuilt = true;
    }
    const msgs = `[${this.lines(l).map((s) => `"${s}"`).join(",")}]`;
    await rcon(`data merge block ${l.x} ${l.y} ${l.z} {front_text:{messages:${msgs},has_glowing_text:1b,color:"yellow"},back_text:{messages:${msgs},has_glowing_text:1b,color:"yellow"}}`);
    return rebuilt;
  }
  async rebuild(filter = () => true) {
    let rebuilt = 0, checked = 0;
    for (const l of this.data.labels.filter(filter)) {
      checked++;
      if (await this.place(l)) rebuilt++;
    }
    if (rebuilt) log("labels", `rebuilt ${rebuilt} of ${checked} labels`);
    return { checked, rebuilt };
  }
  async rename(oldPlace, newPlace, newTitle) {
    const hits = this.data.labels.filter((l) => l.place === oldPlace);
    for (const l of hits) {
      l.place = newPlace;
      l.title = newTitle ?? newPlace;
    }
    if (hits.length) { this.save(); for (const l of hits) await this.place(l); }
    return hits.length;
  }
}

module.exports = { Labels };
