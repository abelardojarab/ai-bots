// Milestones Subsystem: Tracks progressive town achievements and long-term milestones.
// Inspired by Voyager curriculum planning -- provides high-level objectives for the boss and executors.
const path = require("path");
const { readJSON, writeJSON, log } = require("./core");

const FILE = path.join(__dirname, "..", "milestones.json");

const DEFAULT_MILESTONES = [
  {
    id: "outer_walls",
    category: "defense",
    title: "Outer Wall Perimeter",
    desc: "Complete the defensive outer walls enclosing the city, ocean district, and mansion grounds.",
    status: "completed",
    completedAt: "2026-09-13T10:00:00.000Z",
  },
  {
    id: "wall_railway",
    category: "infrastructure",
    title: "Wall Railway Loop",
    desc: "Establish a functioning perimeter railway with 6 stations, cart dispensers, and chests.",
    status: "completed",
    completedAt: "2026-09-13T12:00:00.000Z",
  },
  {
    id: "titanic_liner",
    category: "maritime",
    title: "RMS Titanic & Harbor",
    desc: "Construct the Titanic ocean liner with smoking funnels, safe railings, grand staircase, and deck access.",
    status: "completed",
    completedAt: "2026-09-13T14:00:00.000Z",
  },
  {
    id: "central_storehouse",
    category: "settlement",
    title: "Central Storehouse & Workshop",
    desc: "Stock categorized storehouse chests with materials, tools, and crafting workstations.",
    status: "completed",
    completedAt: "2026-09-13T11:00:00.000Z",
  },
  {
    id: "direction_signposts",
    category: "infrastructure",
    title: "Intersection Signpost Network",
    desc: "Place direction signposts with arrows and London street names at path crossings.",
    status: "completed",
    completedAt: "2026-09-13T15:00:00.000Z",
  },
  {
    id: "town_gazette",
    category: "civic",
    title: "Wolf Ridge Gazette Lectern",
    desc: "Publish regular town news at the self-restoring plaza lectern.",
    status: "completed",
    completedAt: "2026-09-13T16:00:00.000Z",
  },
  {
    id: "sustainable_agriculture",
    category: "agriculture",
    title: "Sustainable Agriculture & Animal Care",
    desc: "Establish regular crop harvesting, animal pens with milk/wool/eggs, and honey harvesting.",
    status: "in_progress",
  },
  {
    id: "science_library",
    category: "civic",
    title: "Science Tower Library",
    desc: "Construct a community study and reading library with bookshelves near the Science Tower when requested.",
    status: "in_progress",
  },
  {
    id: "grand_gardens",
    category: "civic",
    title: "Botanical Plaza Gardens",
    desc: "Plant rich flower gardens across the plaza and surrounding residences.",
    status: "in_progress",
  },
];

class Milestones {
  constructor(filePath = null) {
    this.filePath = filePath || FILE;
    this.data = this.filePath.startsWith("mock")
      ? { milestones: DEFAULT_MILESTONES.map((m) => ({ ...m })) }
      : readJSON(this.filePath, { milestones: DEFAULT_MILESTONES.map((m) => ({ ...m })) });
  }

  save() {
    if (this.filePath.startsWith("mock")) return;
    writeJSON(this.filePath, this.data);
  }

  all() {
    return this.data.milestones;
  }

  get(id) {
    return this.data.milestones.find((m) => m.id === id) ?? null;
  }

  completed() {
    return this.data.milestones.filter((m) => m.status === "completed");
  }

  inProgress() {
    return this.data.milestones.filter((m) => m.status === "in_progress");
  }

  complete(id, note = "") {
    const m = this.get(id);
    if (!m) return null;
    m.status = "completed";
    m.completedAt = new Date().toISOString();
    if (note) m.note = note;
    this.save();
    log("milestones", `achieved milestone: ${m.title}`);
    return m;
  }

  add(title, desc, category = "civic") {
    const id = String(title).toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 30);
    if (this.get(id)) return this.get(id);
    const m = { id, category, title, desc, status: "in_progress", createdAt: new Date().toISOString() };
    this.data.milestones.push(m);
    this.save();
    return m;
  }

  summary() {
    const done = this.completed();
    const active = this.inProgress();
    return `Milestones: ${done.length} completed (${done.slice(-3).map((m) => m.title).join(", ")}), ` +
      `${active.length} in progress: ${active.map((m) => m.title).join("; ")}.`;
  }
}

module.exports = { Milestones, DEFAULT_MILESTONES };
