// The bots' routine reports, kept out of the game's chat: one line per report
// in routine.log, which rotates to routine.1.log and so on. The mayor audits
// them in its review.
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "..", "routine.log");
const MAX_BYTES = 1000000;   // about 4 days of reports
const KEEP = 5;              // old files
const DAY_MS = 86400000;
// what an audit wants to see first
const TROUBLE = new RegExp("\\baudit:|\\b(fail\\w*|blocked|stuck|short"
  + "|missing|stopped|couldn't|can't|hasn't|setting it aside)\\b", "i");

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

  // Returns the reports since the time since (ms) on, at most a day back, for
  // the mayor: those that differ only in numbers are one line with their
  // count and the newest text. Trouble comes first, then the most frequent;
  // what does not fit into maxChars is counted in the last line.
  digest(since, maxChars = 6000) {
    const from = Math.max(since, Date.now() - DAY_MS);
    const groups = new Map();
    for (const file of [this.old(1), this.file]) {
      if (!fs.existsSync(file)) continue;
      for (const line of fs.readFileSync(file, "utf8").split("\n")) {
        const [, at, report] = line.match(/^(\S+) (.+)$/) ?? [];
        if (!(Date.parse(at) >= from)) continue;
        const key = report.replace(/\d+/g, "#");
        const count = (groups.get(key)?.count ?? 0) + 1;
        groups.set(key, { count, report: report.slice(0, 140) });
      }
    }
    const trouble = ({ report }) => Number(TROUBLE.test(report));
    const sorted = [...groups.values()].sort((one, two) =>
      trouble(two) - trouble(one) || two.count - one.count);
    const lines = [];
    let room = maxChars;
    for (const { count, report } of sorted) {
      const line = `${count}x ${report}`;
      if (line.length > room) break;
      room -= line.length;
      lines.push(line);
    }
    const left = sorted.length - lines.length;
    return left > 0 ? [...lines, `(${left} more kinds of report)`] : lines;
  }
}

module.exports = { RoutineLog };
