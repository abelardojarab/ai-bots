// The bots' routine reports, kept out of the game's chat: one line per report
// in routine.log, which rotates to routine.1.log and so on.
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "..", "routine.log");
const MAX_BYTES = 1000000;   // about 4 days of reports
const KEEP = 5;              // old files

class RoutineLog {
  constructor(file = FILE, maxBytes = MAX_BYTES) {
    this.file = file;
    this.maxBytes = maxBytes;
  }

  // Returns the name of the old file number, 1 being the newest.
  old(number) {
    const { dir, name, ext } = path.parse(this.file);
    return path.join(dir, `${name}.${number}${ext}`);
  }

  // Adds what the NPC who reported, on one line.
  add(who, text) {
    const line = `${new Date().toISOString()} ${who}: `
      + `${text.replace(/\s+/g, " ").trim()}\n`;
    const size = fs.statSync(this.file, { throwIfNoEntry: false })?.size ?? 0;
    if (size + Buffer.byteLength(line) > this.maxBytes) {
      for (let number = KEEP; number > 0; number--) {
        const from = number > 1 ? this.old(number - 1) : this.file;
        if (fs.existsSync(from)) fs.renameSync(from, this.old(number));
      }
    }
    fs.appendFileSync(this.file, line);
  }
}

module.exports = { RoutineLog };
