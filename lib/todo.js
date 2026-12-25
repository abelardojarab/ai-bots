// Shared town to-do list (todo.json) with DAG dependencies (topological sort)
// and automatic blocked-task resolution/expiration (no infinite blocked states).
const path = require("path");
const { readJSON, writeJSON, log } = require("./core");

// the to-do jobs Glimmer goes for
const BUILDER = new RegExp("\\b(build|repair|fix|light|lamp|lantern|torch|path|" +
  "road|stair|roof|mine|mining|stone|smelt)(e?s|ing)?\\b");

const FILE = path.join(__dirname, "..", "todo.json");
const MAX_CLOSED = 40;
const MAX_BLOCKED_HOURS = 2; // Tasks blocked longer than 2h with no progress expire
const MAX_RETRIES = 3;       // Max retry attempts before transitioning to "abandoned"

class Todo {
  constructor(filePath = null) {
    this.filePath = filePath || FILE;
    this.data = this.filePath.startsWith("mock") ? { nextId: 1, items: [] } : readJSON(this.filePath, { nextId: 1, items: [] });
  }

  save() {
    // Keep active items ("open", "claimed", "working", "blocked"), and only the last MAX_CLOSED finished/abandoned ones
    const active = this.data.items.filter((i) => !["done", "cancelled", "abandoned"].includes(i.status));
    const closed = this.data.items.filter((i) => ["done", "cancelled", "abandoned"].includes(i.status)).slice(-MAX_CLOSED);
    this.data.items = [...active, ...closed].sort((a, b) => a.id - b.id);
    if (this.filePath.startsWith("mock")) return;
    writeJSON(this.filePath, this.data);
  }

  add(text, by, opts = {}) {
    const rawText = String(text).trim().slice(0, 200);
    // Parse dependencies either from opts.dependsOn or from text like "after #3" / "depends on #3"
    let dependsOn = Array.isArray(opts.dependsOn)
      ? opts.dependsOn.map(Number).filter(Number.isFinite)
      : (Number.isFinite(Number(opts.dependsOn)) ? [Number(opts.dependsOn)] : []);

    const depMatch = rawText.match(/\b(?:after|depends on|following)\s+#?(\d+)\b/i);
    if (depMatch && !dependsOn.includes(Number(depMatch[1]))) {
      dependsOn.push(Number(depMatch[1]));
    }

    const item = {
      id: this.data.nextId++,
      text: rawText,
      by,
      status: "open",
      created: new Date().toISOString(),
      assignee: opts.assignee ?? null,
      dependsOn,
      retries: 0,
      blockedAt: null,
      notes: [],
    };
    this.data.items.push(item);
    this.save();
    return item;
  }

  open() {
    return this.data.items.filter((i) => ["open", "claimed", "working", "blocked"].includes(i.status));
  }

  active() {
    return this.data.items.filter((i) => ["open", "claimed", "working"].includes(i.status));
  }

  get(id) {
    return this.data.items.find((i) => i.id === Number(id)) ?? null;
  }

  find(text) {
    const q = String(text ?? "").toLowerCase();
    const n = q.match(/#?(\d+)/)?.[1];
    if (n && this.get(n)) return this.get(n);
    return this.open().find((i) => i.text.toLowerCase().includes(q) || q.includes(i.text.toLowerCase().slice(0, 20))) ?? null;
  }

  // Check if a task's prerequisites are all completed ("done")
  isReady(item) {
    if (item.status !== "open") return false;
    const deps = item.dependsOn || [];
    if (!deps.length) return true;

    for (const depId of deps) {
      const dep = this.get(depId);
      if (!dep) {
        continue;
      }
      if (dep.status === "cancelled" || dep.status === "abandoned") {
        this.update(item.id, { status: "abandoned" }, `prerequisite #${depId} was ${dep.status}`);
        return false;
      }
      if (dep.status !== "done") {
        return false;
      }
    }
    return true;
  }

  // Topological sort of tasks using Kahn's algorithm (DAG)
  topologicalSort(items = null) {
    const list = items || this.open();
    const itemMap = new Map(list.map((i) => [i.id, i]));
    const inDegree = new Map();
    const graph = new Map();

    for (const i of list) {
      inDegree.set(i.id, 0);
      graph.set(i.id, []);
    }

    for (const i of list) {
      for (const depId of (i.dependsOn || [])) {
        if (itemMap.has(depId)) {
          graph.get(depId).push(i.id);
          inDegree.set(i.id, (inDegree.get(i.id) || 0) + 1);
        }
      }
    }

    const queue = [];
    for (const [id, deg] of inDegree.entries()) {
      if (deg === 0) queue.push(id);
    }

    const sorted = [];
    while (queue.length) {
      const id = queue.shift();
      sorted.push(itemMap.get(id));
      for (const nextId of (graph.get(id) || [])) {
        inDegree.set(nextId, inDegree.get(nextId) - 1);
        if (inDegree.get(nextId) === 0) queue.push(nextId);
      }
    }

    // If there is a cycle, append remaining items at the end to prevent total starvation
    if (sorted.length < list.length) {
      for (const i of list) {
        if (!sorted.includes(i)) {
          if (!i.notes?.some((n) => n.includes("circular dependency"))) {
            i.notes = [...(i.notes || []), `${new Date().toISOString().slice(11, 16)} circular dependency detected`];
          }
          sorted.push(i);
        }
      }
    }

    return sorted;
  }

  // Evaluates utility bid for an NPC claiming an open, ready task
  evaluateBid(item, name, opts = {}) {
    let score = 100;
    const text = item.text.toLowerCase();

    // 1. Direct assignment bonus / penalty
    if (item.assignee === name) score += 200;
    else if (item.assignee && item.assignee !== name) return -9999;

    // 2. Role suitability bidding
    const isMistral = name.toLowerCase() === "mistral";
    const isQwen = name.toLowerCase() === "qwen";
    const isGlimmer = name.toLowerCase() === "glimmer";
    const isGemini = name.toLowerCase() === "gemini";

    if (isMistral && /\b(farm|crops?|wheat|harvest|potatoes?|carrots?|animals?|sheep|wool|cows?|milk|chickens?|eggs?|pigs?|horses?|gardens?|flowers?|honey|bees?)\b/.test(text)) {
      score += 60;
    }
    if (isQwen && /\b(report|news|gazette|craft|bake|bread|tidy|chests?|civic|financial)\b/.test(text)) {
      score += 50;
    }
    if (isGlimmer && BUILDER.test(text)) {
      score += 50;
    }
    if (isGemini && /\b(review|complex|blocked|coordinate|architect|design|unblock)\b/.test(text)) {
      score += 70;
    }

    // 3. Proximity bidding: calculate distance to task location if bot position and places are known
    if (opts.pos && opts.allPlaces) {
      let targetPos = null;
      // Check explicit coordinates in text: e.g. "near 38 53" or "-54 122"
      const coordMatch = text.match(/(-?\d+)(?:\s+|,\s*)(-?\d+)(?:\s+|,\s*)(-?\d+)?/);
      if (coordMatch) {
        const x = Number(coordMatch[1]), z = Number(coordMatch[3] ? coordMatch[3] : coordMatch[2]);
        if (Math.abs(x) < 400 && Math.abs(z) < 400) targetPos = { x, z };
      }
      // Check place names in text
      if (!targetPos) {
        const places = typeof opts.allPlaces === "function" ? opts.allPlaces() : opts.allPlaces;
        for (const [placeName, p] of Object.entries(places || {})) {
          if (text.includes(placeName.toLowerCase())) {
            targetPos = p;
            break;
          }
        }
      }
      if (targetPos) {
        const dist = Math.hypot(opts.pos.x - targetPos.x, opts.pos.z - targetPos.z);
        const proxScore = Math.max(0, 50 - dist / 2);
        score += proxScore;
      }
    }

    return score;
  }

  // The next ready job for this NPC, respecting dependencies, priorities, role bidding, and proximity
  nextFor(name, opts = {}) {
    const sorted = this.topologicalSort(this.open());
    const candidates = sorted.filter((i) => i.status === "open" && (!i.assignee || i.assignee === name) && this.isReady(i));
    if (!candidates.length) return null;

    let bestItem = null;
    let bestScore = -Infinity;

    candidates.forEach((item, index) => {
      // Topological rank gives earlier DAG items a baseline priority
      const basePriority = (candidates.length - index) * 5;
      const bidScore = this.evaluateBid(item, name, opts) + basePriority;
      if (bidScore > bestScore) {
        bestScore = bidScore;
        bestItem = item;
      }
    });

    return bestItem;
  }

  // Auto-resolve or expire blocked tasks (no task remains blocked forever)
  sweepBlocked() {
    const now = Date.now();
    const swept = [];
    for (const i of this.data.items) {
      if (i.status !== "blocked") continue;
      const blockedDuration = i.blockedAt ? now - i.blockedAt : (now - Date.parse(i.updated ?? i.created));
      const retries = i.retries || 0;

      // Rule 1: Exceeded max retries (3 failed attempts) -> abandon
      if (retries >= MAX_RETRIES) {
        this.update(i.id, { status: "abandoned" }, `abandoned: reached maximum retries (${MAX_RETRIES}) without success`);
        swept.push({ id: i.id, text: i.text, action: "abandoned", reason: "max_retries" });
        continue;
      }

      // Rule 2: Blocked for > 2 hours without resolution -> abandon
      if (blockedDuration > MAX_BLOCKED_HOURS * 3600000) {
        this.update(i.id, { status: "abandoned" }, `abandoned: remained blocked for > ${MAX_BLOCKED_HOURS} hours without resolution`);
        swept.push({ id: i.id, text: i.text, action: "abandoned", reason: "timeout" });
        continue;
      }

      // Rule 3: Transient block auto-retry (after 20 minutes cooldown, if retries < MAX_RETRIES)
      if (blockedDuration > 20 * 60000 && retries < MAX_RETRIES) {
        this.update(i.id, { status: "open" }, `auto-retrying (attempt ${retries + 1}/${MAX_RETRIES})`);
        swept.push({ id: i.id, text: i.text, action: "reopened", reason: "cooldown_elapsed" });
      }
    }
    if (swept.length) {
      this.save();
      log("todo", `swept ${swept.length} blocked tasks:`, JSON.stringify(swept));
    }
    return swept;
  }

  update(id, patch, note) {
    const i = this.get(id);
    if (!i) return null;
    if (patch.status === "blocked" && i.status !== "blocked") {
      patch.blockedAt = Date.now();
      patch.retries = (i.retries || 0) + 1;
    } else if (patch.status === "open" && i.status === "blocked") {
      patch.blockedAt = null;
    }
    Object.assign(i, patch, { updated: new Date().toISOString() });
    if (note) i.notes = [...(i.notes ?? []), `${new Date().toISOString().slice(11, 16)} ${note}`].slice(-8);
    this.save();
    return i;
  }

  text(limit = 12) {
    const open = this.open();
    if (!open.length) return "The to-do list is empty.";
    return `To-do list: ${open.slice(0, limit).map((i) => {
      const depStr = i.dependsOn?.length ? ` [after #${i.dependsOn.join(",#")}]` : "";
      return `#${i.id} ${i.text}${depStr} (${i.status}${i.assignee ? `, ${i.assignee}` : ""})`;
    }).join("; ")}.`;
  }
}

module.exports = { Todo, MAX_BLOCKED_HOURS, MAX_RETRIES };
