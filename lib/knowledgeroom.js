// Keeps the Town Knowledge room (lib/bookshelf.js) in step with the
// bots' notes: rewrites only the books that changed since the last
// pass, and copies skills/ and lessons.json to backups/knowledge/ each
// day. The scheduler runs it once a night.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const core = require("./core");
const shelf = require("./bookshelf");

const KEEP_BACKUPS = 14;
const SHELF_SLOTS = 6;
// on the west wall of the y 133 floor, facing into the room: two rows
// of twelve, from the north end (by the stairs) to the south end
const SHELVES = [133, 134].flatMap((y) =>
  Array.from({ length: 12 }, (_, i) => [28, y, 26 + i]));
const LECTERNS = { index: [31, 133, 27], lessons: [31, 133, 36] };
// the last shelf slot holds a lectern's book while it is written
const STAGING = { at: SHELVES[SHELVES.length - 1], slot: SHELF_SLOTS - 1 };
// state of a shelf slot or lectern left part way: rewritten if a book
// still wants it, a shelf slot emptied if none does
const PARTIAL = "partial";
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const digest = (book) => crypto.createHash("sha1")
  .update(JSON.stringify(book)).digest("hex");
const slotKey = (at, slot) => `${at.join(",")}#${slot}`;

class KnowledgeRoom {
  // root: the bots' folder; rcon and today (the date, YYYY-MM-DD) can be
  // replaced for tests
  constructor({ root = path.join(__dirname, ".."), rcon = core.rcon,
    today = () => new Date().toISOString().slice(0, 10) } = {}) {
    this.rcon = rcon;
    this.today = today;
    this.skills = path.join(root, "skills");
    this.lessons = path.join(root, "lessons.json");
    this.state = path.join(root, "knowledge_room.json");
    this.backups = path.join(root, "backups", "knowledge");
  }

  // Returns the books the room should hold now: { shelved, index,
  // lessons }, shelved arranged on the shelves (all slots but the
  // staging one; no notes folder means no books).
  books() {
    const files = fs.existsSync(this.skills)
      ? fs.readdirSync(this.skills).filter((file) => file.endsWith(".md"))
      : [];
    const notes = files.map((file) => shelf.noteBook(
      fs.readFileSync(path.join(this.skills, file), "utf8"), file));
    const shelved = shelf.arrange(notes)
      .slice(0, SHELVES.length * SHELF_SLOTS - 1);
    const lessons = core.readJSON(this.lessons, { lessons: [] }).lessons
      ?? [];
    return { shelved, index: shelf.indexBook(shelved),
      lessons: shelf.lessonsBook(lessons) };
  }

  // Writes the books that changed, empties shelf slots no book uses any
  // more, and backs the notes up. Returns how many books it wrote.
  async refresh() {
    this.backup();
    const state = core.readJSON(this.state, { slots: {} });
    const { shelved, index, lessons } = this.books();
    const want = new Map(shelved.map((book) =>
      [slotKey(SHELVES[book.shelf], book.slot), book]));
    let wrote = 0;
    // what was done is saved even when a command throws part way
    try {
      for (const at of SHELVES) {
        for (let slot = 0; slot < SHELF_SLOTS; slot++) {
          const key = slotKey(at, slot);
          const book = want.get(key);
          const hash = book ? digest(book) : null;
          const was = state.slots[key];
          if ((was ?? null) === hash) continue;
          // part done until the server took it all (or none of it)
          state.slots[key] = PARTIAL;
          const done = book ? await this.write(book, at, slot)
            : await this.empty(at, slot);
          if (done === true) state.slots[key] = hash;
          else if (done === false) state.slots[key] = was;
          if (done === true && book) wrote++;
        }
      }
      for (const [name, book] of [["index", index], ["lessons", lessons]]) {
        const hash = digest(book);
        if (state.slots[name] === hash) continue;
        // until the copy is done the lectern (and the staging slot) may
        // hold part of a book: marked so, a later pass goes through
        // toLectern() again, even for a book the lectern held before,
        // and that empties the staging slot too
        state.slots[name] = PARTIAL;
        if (!(await this.toLectern(book, LECTERNS[name]))) continue;
        state.slots[name] = hash;
        wrote++;
      }
    } finally {
      core.writeJSON(this.state, state);
    }
    core.log("library", `town knowledge: ${wrote} books rewritten, `
      + `${shelved.length} on the shelves`);
    return wrote;
  }

  // Returns true when the server took every command, false when it took
  // none (a shelf in an unloaded chunk: written on a later pass), and
  // PARTIAL when it stopped part way.
  async write(book, at, slot) {
    const commands = shelf.bookCommands(book, at, slot);
    for (const [i, command] of commands.entries()) {
      const reply = String(await this.rcon(command));
      if (!/^Replaced/.test(reply)) return i === 0 ? false : PARTIAL;
    }
    return true;
  }

  // Returns whether the slot is empty now.
  async empty(at, slot) {
    const reply = await this.rcon(`item replace block ${at.join(" ")} `
      + `container.${slot} with minecraft:air`);
    return /^Replaced/.test(String(reply));
  }

  // A lectern is not a container: the book is written in the staging
  // slot, copied onto the lectern, and the slot emptied again, whatever
  // happened. Returns whether the lectern holds the book and the staging
  // slot is empty.
  async toLectern(book, [x, y, z]) {
    const { at, slot } = STAGING;
    const lectern = `block ${x} ${y} ${z}`;
    const taken = /^(Modified|Nothing changed)/;
    let copied = false;
    try {
      if ((await this.write(book, at, slot)) !== true) return false;
      const reply = await this.rcon(`data modify ${lectern} Book set from `
        + `block ${at.join(" ")} Items[{Slot:${slot}b}]`);
      copied = taken.test(String(reply));
      if (copied) {
        // the copied item keeps its slot number: drop it (or find none)
        const reply = await this.rcon(`data remove ${lectern} Book.Slot`);
        copied = /^(Modified|Found no elements)/.test(String(reply));
      }
    } finally {
      const emptied = await this.empty(at, slot);
      copied = copied && emptied;
    }
    return copied;
  }

  // Copies skills/ and lessons.json to backups/knowledge/<date>/ once a
  // day, keeping the newest KEEP_BACKUPS days; with neither there is
  // nothing to keep, and no backup. The copy is made in backups/
  // knowledge/.tmp (cleared first, whatever day a crash left it on) and
  // renamed only once it is whole, so a failed copy is tried again on the
  // next pass.
  backup() {
    const day = this.today();
    const dir = path.join(this.backups, day);
    if (fs.existsSync(dir)) return;
    if (!fs.existsSync(this.skills) && !fs.existsSync(this.lessons)) return;
    const partial = path.join(this.backups, ".tmp");
    fs.rmSync(partial, { recursive: true, force: true });
    try {
      fs.mkdirSync(partial, { recursive: true });
      if (fs.existsSync(this.skills)) {
        fs.cpSync(this.skills, path.join(partial, "skills"),
          { recursive: true });
      }
      if (fs.existsSync(this.lessons)) {
        fs.copyFileSync(this.lessons, path.join(partial, "lessons.json"));
      }
      fs.renameSync(partial, dir);
    } catch (error) {
      fs.rmSync(partial, { recursive: true, force: true });
      throw error;
    }
    const days = fs.readdirSync(this.backups).filter((name) => DAY.test(name))
      .sort();
    for (const old of days.slice(0, -KEEP_BACKUPS)) {
      fs.rmSync(path.join(this.backups, old), { recursive: true, force: true });
    }
    core.log("library", "backed up the skill notes and lessons to "
      + `backups/knowledge/${day}`);
  }
}

module.exports = { KnowledgeRoom };
