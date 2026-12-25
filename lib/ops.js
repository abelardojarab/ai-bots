// Allowlisted operations for the boss NPC. No shell and no host access: only these fixed commands, using RCON, the
// bots' own process, and the AI servers' read-only status endpoints. Every call is written to tools_audit.log.
const fs = require("fs");
const path = require("path");
const { log, rcon } = require("./core");

const AUDIT = path.join(__dirname, "..", "tools_audit.log");
const LOGBUF = [];
// keep the bots' own recent log lines (for "logs")
const origLog = console.log;
console.log = (...a) => { try { LOGBUF.push(a.map(String).join(" ")); if (LOGBUF.length > 400) LOGBUF.splice(0, LOGBUF.length - 400); } catch {} origLog(...a); };

const TASKS = { survey: "remap", signposts: "signposts", labels: "labels", maintenance: "maintenance", villagers: "villagers", carts: "carts", news: "news" };

class Ops {
  constructor(D, secrets = []) { this.D = D; this.secrets = secrets.filter((s) => s && s.length >= 6); this.started = Date.now(); }
  redact(t) { let s = String(t ?? ""); for (const x of this.secrets) s = s.split(x).join("[redacted]"); return s; }
  audit(who, cmd, out) { try { fs.appendFileSync(AUDIT, `${new Date().toISOString()} ${who} OPS ${JSON.stringify(cmd)} -> ${JSON.stringify(String(out)).slice(0, 200)}\n`); } catch {} }
  help() {
    return "OPS commands: server (players, time, tick speed) | bots (NPC status, memory, uptime) | logs [lines] (the bots' recent log) | ai (Qwen's vLLM load and Mistral's Ollama GPU memory) | census | inventory | survey | signposts | labels | maintenance | villagers | carts | news | reconnect <npc> | restart bots (asks the player first)";
  }

  async run(who, line, { confirmed = false } = {}) {
    const D = this.D;
    const [cmd, ...rest] = String(line ?? "").trim().toLowerCase().split(/\s+/);
    let out;
    switch (cmd) {
      case "help": case "": out = this.help(); break;
      case "server": {
        const list = await rcon("list"), time = await rcon("time query day"), tick = await rcon("tick query");
        out = `${list?.trim()}\n${time?.trim()}\n${tick?.trim() ?? ""}`;
        break;
      }
      case "bots": {
        const mem = process.memoryUsage();
        const up = Math.round((Date.now() - this.started) / 60000);
        const npcs = [...D.team.members.values()].map((m) => `${m.name}: ${m.bot?.entity ? `online at ${m.bot.entity.position.floored()}` : "offline"}, ${m.busy?.label ?? "free"}${m.queue?.length ? `, ${m.queue.length} queued` : ""}`);
        out = `bots process up ${up} min, memory ${Math.round(mem.rss / 1048576)} MB\n${npcs.join("\n")}`;
        break;
      }
      case "logs": {
        const n = Math.max(5, Math.min(Number(rest[0]) || 30, 80));
        out = LOGBUF.slice(-n).join("\n");
        break;
      }
      case "ai": case "gpu": {
        const parts = [];
        try {
          const m = await (await fetch("http://vllm:8000/metrics", { signal: AbortSignal.timeout(8000) })).text();
          const g = (k) => m.match(new RegExp(`^vllm:${k}\\{[^}]*\\} ([\\d.e+-]+)`, "m"))?.[1];
          parts.push(`Qwen (vLLM on the L4 GPUs): ${g("num_requests_running") ?? "?"} running, ${g("num_requests_waiting") ?? "?"} waiting, KV cache ${Math.round(Number(g("kv_cache_usage_perc") ?? 0) * 100)}% used`);
        } catch (e) { parts.push(`vLLM status unavailable (${e.message})`); }
        try {
          const d = await (await fetch("http://192.168.3.13:11434/api/ps", { signal: AbortSignal.timeout(8000) })).json();
          parts.push(`Mistral (Ollama): ${(d.models ?? []).map((x) => `${x.name} loaded, ${Math.round((x.size_vram ?? 0) / 1073741824)} GB in GPU memory`).join("; ") || "no model loaded"}`);
        } catch (e) { parts.push(`Ollama status unavailable (${e.message})`); }
        if (cmd === "gpu") parts.push("(Direct nvidia-smi isn't available to the NPCs - this is what the AI servers report.)");
        out = parts.join("\n");
        break;
      }
      case "census": out = JSON.stringify(await D.animals.census()); break;
      case "inventory": await D.inventory.refresh(); out = D.inventory.summary(40); break;
      case "reconnect": {
        const m = D.team.get(rest[0]);
        if (!m) { out = `no NPC called ${rest[0]}`; break; }
        m.bot?.quit?.("reconnecting");
        out = `${m.name} is reconnecting`;
        break;
      }
      case "restart": {
        if (rest[0] !== "bots") { out = "only 'restart bots' is allowed"; break; }
        if (!confirmed) { out = "NEEDS_CONFIRMATION"; break; }
        out = "restarting the bots in 5 seconds (the container brings them back automatically)";
        log("ops", `${who} restarts the bots`);
        setTimeout(() => process.exit(0), 5000);
        break;
      }
      default: {
        const task = TASKS[cmd];
        if (!task) { out = `not an allowed command. ${this.help()}`; break; }
        const worker = D.team.online().filter((m) => !m.cfg.paid && !m.running).sort((a, b) => a.queue.length - b.queue.length)[0] ?? D.team.get(who);
        worker.enqueue({ type: task, text: task === "news" ? "write" : "", requestedAt: Date.now() });
        out = `${worker.name} is running ${cmd} now`;
      }
    }
    out = this.redact(out).slice(0, 3000);
    this.audit(who, line, out);
    log("ops", `${who}: ${line}`);
    return out;
  }
}

module.exports = { Ops };
