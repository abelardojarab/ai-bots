// What the human players build (player_builds.json, local data): the
// NPCs watch the blocks that change near them, group one player's
// placements into build sessions and keep a short note of each finished
// session, so the bots can learn the player's taste.
// Mineflayer does not say who placed a block, so this guesses: a block
// is a player's when it went from air to that block within REACH of
// the player's eyes while the player held an item of the same name (a
// wall torch or wall sign counts for its item). It misses blocks whose
// item has another name (redstone wire, crops), blocks placed into
// water or over grass and blocks a player sets with commands, and it
// takes an NPC's setblock next to a player holding that block for the
// player's.
const path = require("path");
const { readJSON, writeJSON, log } = require("./core");

const FILE = path.join(__dirname, "..", "player_builds.json");
const KEEP = 60;            // notes kept, newest last
const REACH = 6;            // blocks from the eyes a player places at
const EYES = 1.62;          // eye height above a player's feet
const SPREAD = 20;          // blocks from a session's box that join it
const GAP = 3 * 60000;      // ms without a placement that end a session
const SAME = 5000;          // ms in which a second bot's report repeats
const MIN_BLOCKS = 8;       // fewer placements are not a build
const PALETTE = 12;         // most used blocks kept in a note
const SPECTATOR = 3;
const AIR = new Set(["air", "cave_air", "void_air"]);
const TASTE = 3;            // notes in the design prompt
// the build kinds a design's description can name, the first that
// matches; any other is a building
const KINDS = { path: /\b(path|road|street|bridge|walkway)s?\b/i,
  // "well-lit" is not a well
  decoration: new RegExp("\\b((statue|fountain|garden|lamp|well)s?"
    + "|(bench|arch)(es)?)\\b(?!-)", "i") };
const FEATURES = { stairs: /_stairs$/, slabs: /_slab$/,
  fences: /_fence$/, walls: /_wall$/, lanterns: /lantern$/,
  panes: /_pane$/, doors: /_door$/ };

// Returns the name of the player in players ({ name, eye, held }) who
// placed block (a block name) at position: the one nearest its centre
// within REACH whose held item names the block. Returns null when no
// player does.
function placer(position, block, players) {
  const item = block.replace("wall_", "");
  let best = null, bestDistance = Infinity;
  for (const player of players) {
    if (player.held !== item) continue;
    const distance = Math.hypot(position.x + 0.5 - player.eye.x,
      position.y + 0.5 - player.eye.y, position.z + 0.5 - player.eye.z);
    if (distance > REACH || distance >= bestDistance) continue;
    best = player.name;
    bestDistance = distance;
  }
  return best;
}

// Adds placement ({ player, x, y, z, block, at }) to the session in
// sessions of the same player whose box it is within SPREAD of and
// whose last placement is less than GAP before it, or else to a new
// session it pushes onto sessions.
function addPlacement(sessions, placement) {
  const { player, x, y, z, block, at } = placement;
  const off = (low, high, value) => Math.max(low - value, value - high);
  let session = sessions.find(({ box, ...open }) =>
    open.player === player && at - open.last < GAP &&
    Math.max(off(box.x1, box.x2, x), off(box.y1, box.y2, y),
      off(box.z1, box.z2, z)) <= SPREAD);
  if (!session) {
    session = { player, first: at, count: 0, blocks: {},
      box: { x1: x, x2: x, y1: y, y2: y, z1: z, z2: z } };
    sessions.push(session);
  }
  const { box } = session;
  Object.assign(box, { x1: Math.min(box.x1, x), x2: Math.max(box.x2, x),
    y1: Math.min(box.y1, y), y2: Math.max(box.y2, y),
    z1: Math.min(box.z1, z), z2: Math.max(box.z2, z) });
  session.last = at;
  session.count++;
  session.blocks[block] = (session.blocks[block] ?? 0) + 1;
}

// Returns the note of a finished session, without its place: where
// and when, its PALETTE most used blocks, its size, how many stairs,
// slabs, fences, walls, lanterns, panes and doors it has (those it has
// any of), and its kind: a path (at most 2 high, 6 or more long and 3
// or more times as long as wide), a building (4 or more in every
// direction) or else a decoration.
function summarize(session) {
  const { box, blocks } = session;
  const size = { w: box.x2 - box.x1 + 1, d: box.z2 - box.z1 + 1,
    h: box.y2 - box.y1 + 1 };
  const long = Math.max(size.w, size.d), short = Math.min(size.w, size.d);
  const kind = size.h <= 2 && long >= 6 && long >= 3 * short ? "path"
    : size.h >= 4 && short >= 4 ? "building" : "decoration";
  const features = {};
  for (const [name, pattern] of Object.entries(FEATURES)) {
    const count = Object.entries(blocks)
      .filter(([block]) => pattern.test(block))
      .reduce((total, [, used]) => total + used, 0);
    if (count) features[name] = count;
  }
  return {
    player: session.player,
    at: new Date(session.first).toISOString(),
    minutes: Math.round((session.last - session.first) / 60000),
    x: Math.round((box.x1 + box.x2) / 2),
    z: Math.round((box.z1 + box.z2) / 2),
    kind, count: session.count, size, features,
    palette: Object.entries(blocks)
      .sort(([, left], [, right]) => right - left).slice(0, PALETTE),
  };
}

// Returns note in one line: "<player> built a <kind> <w>x<d>x<h> near
// <place>: <block> <count>, ...", then "; <count> <feature>, ..." when
// it has features.
function describe(note) {
  const { w, d, h } = note.size;
  const features = Object.entries(note.features)
    .map(([name, count]) => `${count} ${name}`).join(", ");
  return `${note.player} built a ${note.kind} ${w}x${d}x${h} near ` +
    `${note.place}: ${note.palette.map(([block, count]) =>
      `${block} ${count}`).join(", ")}${features ? `; ${features}` : ""}`;
}

class PlayerBuilds {
  // team: lib/team.js's Team (who is an NPC); placeOf(position): the name
  // of the place nearest it; exclude: the lower-case names of helper bots
  // that are not people.
  constructor({ team, placeOf, exclude, file = FILE }) {
    Object.assign(this, { team, placeOf, exclude, file });
    this.data = readJSON(file, { notes: [] });
    this.open = [];
    this.seen = new Map();   // "x,y,z block" -> when it was added
  }

  // Adds the block bot saw change from oldBlock to newBlock to its
  // placer's session (see placer()) when it went from air to a block
  // next to a human player, not a spectator. Adds it once however many
  // bots report it within SAME. now: when the change was seen, in ms.
  blockUpdate(bot, oldBlock, newBlock, now = Date.now()) {
    if (!AIR.has(oldBlock?.name) || !newBlock || AIR.has(newBlock.name)) {
      return;
    }
    const { name, position } = newBlock, { x, y, z } = position;
    const key = `${x},${y},${z} ${name}`;
    if (now - (this.seen.get(key) ?? -Infinity) < SAME) return;
    const players = Object.values(bot.players).filter((player) =>
      player.entity && player.gamemode !== SPECTATOR &&
      !this.team.isNpc(player.username) &&
      !this.exclude.has(player.username.toLowerCase()))
      .map((player) => ({ name: player.username,
        held: player.entity.heldItem?.name,
        eye: player.entity.position.offset(0, EYES, 0) }));
    const player = placer(position, name, players);
    if (!player) return;
    for (const [old, at] of this.seen) {
      if (now - at >= SAME) this.seen.delete(old);
    }
    this.seen.set(key, now);
    addPlacement(this.open, { player, x, y, z, block: name, at: now });
  }

  // Ends every session whose last placement is GAP or more before now,
  // and notes those with MIN_BLOCKS placements or more, keeping the
  // KEEP newest notes.
  flush(now = Date.now()) {
    const ended = this.open.filter((session) => now - session.last >= GAP);
    this.open = this.open.filter((session) => !ended.includes(session));
    const notes = ended.filter((session) => session.count >= MIN_BLOCKS)
      .map((session) => {
        const note = summarize(session);
        return { ...note, place: this.placeOf(note) };
      });
    if (!notes.length) return;
    this.data.notes = [...this.data.notes, ...notes].slice(-KEEP);
    writeJSON(this.file, this.data);
    for (const note of notes) log("builds", describe(note));
  }

  // Returns up to count newest notes, newest first, one line each (see
  // describe()); none unless count is over 0.
  recent(count) {
    return count > 0
      ? this.data.notes.slice(-count).reverse().map(describe) : [];
  }

  // Returns the design prompt's paragraph on how the players build, for
  // a build described as description: the newest notes of the kind it
  // names (see KINDS), then the newest of other kinds, up to TASTE.
  // Returns "" without notes.
  taste(description) {
    const kind = Object.keys(KINDS)
      .find((name) => KINDS[name].test(description)) ?? "building";
    const newest = this.data.notes.toReversed();
    const picked = [...newest.filter((note) => note.kind === kind),
      ...newest.filter((note) => note.kind !== kind)].slice(0, TASTE);
    if (!picked.length) return "";
    return "\n\nHow the players build here (follow their taste in blocks " +
      `and details):\n${picked.map((note) => `- ${describe(note)}`)
        .join("\n")}`;
  }
}

module.exports = { PlayerBuilds, placer, addPlacement, summarize,
  describe };
