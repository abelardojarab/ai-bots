// Shared town to-do list (todo.json). Players add jobs; a free NPC claims the oldest open one, works it and marks it
// done (or blocked with a note). Everyone reads the same list, so nobody takes a job someone else already has.
const path = require("path");
const { readJSON, writeJSON } = require("./core");

const FILE = path.join(__dirname, "..", "todo.json");

class Todo {
  constructor() { this.data = readJSON(FILE, { nextId: 1, items: [] }); }
  save() {
    // keep every open item, and only the last 40 finished ones
    const open = this.data.items.filter((i) => !["done", "cancelled"].includes(i.status));
    const closed = this.data.items.filter((i) => ["done", "cancelled"].includes(i.status)).slice(-40);
    this.data.items = [...open, ...closed].sort((a, b) => a.id - b.id);
    writeJSON(FILE, this.data);
  }
  add(text, by, opts = {}) {
    const item = { id: this.data.nextId++, text: String(text).trim().slice(0, 200), by, status: "open", created: new Date().toISOString(), assignee: opts.assignee ?? null, notes: [] };
    this.data.items.push(item);
    this.save();
    return item;
  }
  open() { return this.data.items.filter((i) => ["open", "claimed", "working", "blocked"].includes(i.status)); }
  get(id) { return this.data.items.find((i) => i.id === Number(id)) ?? null; }
  find(text) {
    const q = String(text ?? "").toLowerCase();
    const n = q.match(/#?(\d+)/)?.[1];
    if (n && this.get(n)) return this.get(n);
    return this.open().find((i) => i.text.toLowerCase().includes(q) || q.includes(i.text.toLowerCase().slice(0, 20))) ?? null;
  }
  // the next job for this NPC: one already assigned to it, else the oldest unassigned open one
  nextFor(name) {
    return this.data.items.find((i) => i.status === "open" && i.assignee === name) ?? this.data.items.find((i) => i.status === "open" && !i.assignee) ?? null;
  }
  update(id, patch, note) {
    const i = this.get(id);
    if (!i) return null;
    Object.assign(i, patch, { updated: new Date().toISOString() });
    if (note) i.notes = [...(i.notes ?? []), `${new Date().toISOString().slice(11, 16)} ${note}`].slice(-6);
    this.save();
    return i;
  }
  text(limit = 12) {
    const open = this.open();
    if (!open.length) return "The to-do list is empty.";
    return `To-do list: ${open.slice(0, limit).map((i) => `#${i.id} ${i.text} (${i.status}${i.assignee ? `, ${i.assignee}` : ""})`).join("; ")}.`;
  }
}

module.exports = { Todo };
