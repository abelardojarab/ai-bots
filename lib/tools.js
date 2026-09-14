// NPC file tools: read project files and edit the rules (config/ and skills/). Rule files are validated before they
// are saved, the previous version is backed up to config/backups, and every access goes to tools_audit.log.
const fs = require("fs");
const path = require("path");
const { log, readJSON } = require("./core");

const APP = path.join(__dirname, "..");
const AUDIT = path.join(APP, "tools_audit.log");
const BACKUPS = path.join(APP, "config", "backups");
const WRITABLE = [path.join(APP, "config"), path.join(APP, "skills")];

function audit(who, kind, detail, result) {
  const line = `${new Date().toISOString()} ${who} ${kind} ${JSON.stringify(detail).slice(0, 300)} -> ${JSON.stringify(String(result ?? "")).slice(0, 200)}\n`;
  try { fs.appendFileSync(AUDIT, line); } catch {}
}
function inside(p, roots) {
  const abs = path.resolve(APP, String(p).trim().replace(/^~\/containers\/ai-bots\/?/, "").replace(/^\/app\/?/, ""));
  return roots.some((r) => abs === r || abs.startsWith(r + path.sep)) ? abs : null;
}

class Tools {
  constructor(secretValues = []) { this.secrets = secretValues.filter((s) => s && s.length >= 6); }
  redact(text) { let t = String(text ?? ""); for (const s of this.secrets) t = t.split(s).join("[redacted]"); return t; }

  read(who, rel) {
    const abs = inside(rel, [APP]);
    if (!abs) return "(only files inside ~/containers/ai-bots can be read)";
    try {
      const st = fs.statSync(abs);
      if (st.isDirectory()) return `Directory ${rel}:\n${fs.readdirSync(abs).slice(0, 80).join("\n")}`;
      const text = fs.readFileSync(abs, "utf8");
      audit(who, "READ", rel, `${text.length} chars`);
      return this.redact(text.length > 6000 ? `${text.slice(0, 6000)}\n...(${text.length - 6000} more characters)` : text);
    } catch (e) { return `(could not read ${rel}: ${e.message})`; }
  }

  // save a rules/skill file: JSON must parse, behaviors.json must keep its main sections, the old version is backed up
  write(who, rel, content) {
    const abs = inside(rel, WRITABLE);
    if (!abs) return "(rules can only be written inside config/ and skills/)";
    if (abs.startsWith(BACKUPS)) return "(backups are read-only)";
    let body = String(content ?? "");
    if (abs.endsWith(".json")) {
      let parsed;
      try { parsed = JSON.parse(body); } catch (e) { return `(not saved: invalid JSON - ${e.message})`; }
      if (path.basename(abs) === "behaviors.json") {
        const old = readJSON(abs, {});
        const missing = ["walls", "mainPlaces", "schedules", "agenda", "personaRules", "roles"].filter((k) => old[k] !== undefined && parsed[k] === undefined);
        if (missing.length) return `(not saved: behaviors.json would lose ${missing.join(", ")})`;
      }
      if (path.basename(abs) === "npcs.json" && !Array.isArray(parsed.npcs)) return "(not saved: npcs.json needs an npcs list)";
      body = JSON.stringify(parsed, null, 2);
    }
    try {
      fs.mkdirSync(BACKUPS, { recursive: true });
      if (fs.existsSync(abs)) fs.copyFileSync(abs, path.join(BACKUPS, `${path.basename(abs)}.${Date.now()}.${who}`));
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      const tmp = `${abs}.tmp`;
      fs.writeFileSync(tmp, body);
      fs.renameSync(tmp, abs);
      const all = fs.readdirSync(BACKUPS).map((f) => [f, fs.statSync(path.join(BACKUPS, f)).mtimeMs]).sort((a, b) => b[1] - a[1]);
      for (const [f] of all.slice(30)) fs.unlinkSync(path.join(BACKUPS, f));
      audit(who, "WRITE", rel, `${body.length} chars`);
      log("tools", `${who} wrote ${rel}`);
      return `saved ${rel} (previous version backed up in config/backups)`;
    } catch (e) { return `(could not save ${rel}: ${e.message})`; }
  }

  // change ONE setting inside a JSON rules file: "social.chance" = 0.3, "personaRules[+]" = "new rule" (append)
  set(who, rel, dotted, rawValue) {
    const abs = inside(rel, WRITABLE);
    if (!abs || !abs.endsWith(".json")) return "(SET works on JSON files inside config/ and skills/)";
    let value;
    try { value = JSON.parse(rawValue); } catch { value = String(rawValue).trim().replace(/^["']|["']$/g, ""); }
    const data = readJSON(abs, null);
    if (!data) return `(could not read ${rel})`;
    const keys = String(dotted).split(".").filter(Boolean);
    let node = data;
    for (let i = 0; i < keys.length - 1; i++) {
      const k = keys[i];
      if (node[k] === undefined) node[k] = {};
      if (typeof node[k] !== "object") return `(not saved: ${keys.slice(0, i + 1).join(".")} is not a section)`;
      node = node[k];
    }
    let last = keys.at(-1);
    const append = /\[\+\]$/.test(last);
    if (append) { last = last.replace(/\[\+\]$/, ""); if (!Array.isArray(node[last])) return `(not saved: ${dotted} is not a list)`; node[last].push(value); }
    else node[last] = value;
    return this.write(who, rel, JSON.stringify(data));
  }
}

module.exports = { Tools };
