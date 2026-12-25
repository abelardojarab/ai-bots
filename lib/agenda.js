// Who does what at which time of the day: config/behaviors.json "agenda",
// and over it agenda.json, the plans that the mayor makes at each review.
const path = require("path");
const { readJSON, writeJSON } = require("./core");

const FILE = path.join(__dirname, "..", "agenda.json");

class Agenda {
  // behaviors: the live settings, which may be read again at any time.
  constructor(behaviors, file = FILE) {
    this.behaviors = behaviors;
    this.file = file;
    this.plans = readJSON(file, {});
  }

  // Returns the slots { from, to, label, do } of an NPC's day.
  of(name) {
    const { agenda } = this.behaviors;
    const set = agenda[name] ?? agenda.default;
    if (!this.plans[name]) return set;
    return [...this.plans[name], ...set.filter(({ do: what }) =>
      what === "sleep")];
  }

  // Replaces the NPC's plan for the day; its nights are those of the settings.
  plan(name, slots) {
    this.plans[name] = slots.filter(({ to }) => to <= 12500);
    writeJSON(this.file, this.plans);
  }
}

module.exports = { Agenda };
