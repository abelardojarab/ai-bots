// Shared plumbing for every NPC: logging, RCON, LLM calls, web research, JSON files.
const fs = require("fs");
const net = require("net");

const RCON_HOST = "minecraft-java";
const RCON_PORT = 25575;
const FIRECRAWL_URL = "http://firecrawl-api:3002/v2/search";

function log(who, ...args) {
  console.log(new Date().toISOString().slice(11, 19), `[${who}]`, ...args);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
}

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}
function writeJSON(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

// ---------- minimal Source RCON client (one shared connection) ----------
class Rcon {
  constructor() {
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = Buffer.alloc(0);
    this.connected = false;
  }
  connect() {
    return new Promise((resolve, reject) => {
      // read here, not in the callback, where a missing file would throw
      // out of reach of the caller
      const { RCON_PASSWORD } = require("/secrets/secrets.js");
      this.socket = net.createConnection(RCON_PORT, RCON_HOST, () => {
        this._send(3, RCON_PASSWORD)
          .then(() => { this.connected = true; resolve(); }).catch(reject);
      });
      this.socket.on("data", (d) => this._onData(d));
      this.socket.on("error", (e) => { this.connected = false; reject(e); });
      this.socket.on("close", () => { this.connected = false; });
    });
  }
  _onData(data) {
    this.buffer = Buffer.concat([this.buffer, data]);
    while (this.buffer.length >= 4) {
      const len = this.buffer.readInt32LE(0);
      if (this.buffer.length < 4 + len) break;
      const packet = this.buffer.subarray(0, 4 + len);
      this.buffer = this.buffer.subarray(4 + len);
      const id = packet.readInt32LE(4);
      const body = packet.subarray(12, packet.length - 2).toString("utf8");
      const cb = this.pending.get(id) ?? (id === -1 ? [...this.pending.values()][0] : null);
      if (cb) cb(body, id);
    }
  }
  _send(type, payload) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const payloadBuf = Buffer.from(payload + "\0\0", "utf8");
      const packet = Buffer.alloc(12 + payloadBuf.length);
      packet.writeInt32LE(8 + payloadBuf.length, 0);
      packet.writeInt32LE(id, 4);
      packet.writeInt32LE(type, 8);
      payloadBuf.copy(packet, 12);
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("rcon timeout")); }, 8000);
      this.pending.set(id, (body, respId) => {
        clearTimeout(timer);
        this.pending.delete(id);
        if (type === 3 && respId === -1) reject(new Error("rcon auth failed"));
        else resolve(body);
      });
      this.socket.write(packet);
    });
  }
}
let rconClient = null;
let connecting = null;
// Minecraft's RCON handles one request at a time per connection, so commands are sent strictly one after another.
let rconChain = Promise.resolve();
function rcon(cmd) {
  const run = rconChain.then(() => rconNow(cmd));
  rconChain = run.catch(() => {});
  return run;
}
async function rconNow(cmd) {
  try {
    if (!rconClient || !rconClient.connected) {
      if (!connecting) {
        connecting = (async () => { const c = new Rcon(); await c.connect(); rconClient = c; })().finally(() => { connecting = null; });
      }
      await connecting;
    }
    return await rconClient._send(2, cmd);
  } catch (e) {
    log("rcon", `"${cmd.slice(0, 60)}" failed:`, e.message);
    rconClient = null;
    return null;
  }
}

// Position + facing of any entity by name (players or NPCs), straight from the server.
async function locate(name) {
  const p = await rcon(`data get entity ${name} Pos`);
  const m = p?.match(/\[(-?[\d.]+)d, (-?[\d.]+)d, (-?[\d.]+)d\]/);
  if (!m) return null;
  const r = await rcon(`data get entity ${name} Rotation`);
  const rm = r?.match(/\[(-?[\d.]+)f, (-?[\d.]+)f\]/);
  return { x: +m[1], y: +m[2], z: +m[3], yaw: rm ? +rm[1] : 0, pitch: rm ? +rm[2] : 0 };
}

// ---------- LLM + web ----------
// One JSON line per LLM call in usage.jsonl: who, model, tokens, latency and which function asked
// (so costs can be estimated per NPC and per feature). Never throws.
const USAGE_PATH = require("path").join(__dirname, "..", "usage.jsonl");
function logUsage(llm, usage, ms) {
  try {
    // first frame outside this file and node internals (after an await the useful frames are "at async X")
    const frame = new Error().stack.split("\n").slice(1).find((l) => !/core\.js|node:internal|processTicksAndRejections/.test(l)) ?? "";
    const caller = frame.match(/at (?:async )?([\w.<>$]+)/)?.[1] ?? "?";
    fs.appendFileSync(USAGE_PATH, JSON.stringify({
      at: new Date().toISOString(), npc: llm.npc ?? "?", model: llm.model, caller, ms,
      in: usage?.prompt_tokens ?? null, out: usage?.completion_tokens ?? null,
      cached: usage?.prompt_tokens_details?.cached_tokens ?? null,
      thinking: usage?.completion_tokens_details?.reasoning_tokens ?? null,
    }) + "\n");
  } catch {}
}

async function chatLLM(llm, system, user, opts = {}) {
  const t0 = Date.now();
  const res = await fetch(llm.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(llm.headers ?? {}) },
    body: JSON.stringify({
      model: llm.model,
      messages: [{ role: "system", content: system }, ...(opts.history ?? []), { role: "user", content: user }],
      // A model that thinks first spends this limit on its thoughts too.
      max_tokens: (opts.maxTokens ?? 800) + (llm.thinkingTokens ?? 0),
      ...(llm.extraBody ?? {}),   // e.g. Qwen: no hidden "thinking", so replies are fast and never empty
    }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 90000),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
  const data = await res.json();
  logUsage(llm, data.usage, Date.now() - t0);
  return (data.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

async function firecrawlResearch(query) {
  const res = await fetch(FIRECRAWL_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, limit: 3, scrapeOptions: { formats: ["markdown"], onlyMainContent: true } }),
    signal: AbortSignal.timeout(120000),
  });
  const data = await res.json();
  const results = data?.data?.web ?? [];
  return results.map((r, i) => {
    const md = (r.markdown ?? "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ");
    return `${i + 1}. ${r.title ?? ""} (${r.url ?? ""})\n${(md || r.description || "").slice(0, 2500)}`;
  }).join("\n\n") || "No search results found.";
}

async function firecrawlSearch(query) {
  const res = await fetch(FIRECRAWL_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, limit: 3 }),
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json();
  const results = data?.data?.web ?? [];
  if (!results.length) return "No search results found.";
  return results.map((r, i) => `${i + 1}. ${r.title ?? ""} - ${r.description ?? r.url ?? ""}`).join("\n");
}

// One writer at a time per shared file (all NPCs run in this process): withLock(file, async () => { read, change, write }).
const locks = new Map();
function withLock(key, fn) {
  const prev = locks.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  locks.set(key, run.catch(() => {}));
  return run;
}
// read-change-write a JSON file under its lock (re-reads from disk, so edits by others aren't lost)
function updateJSON(file, fallback, change) {
  return withLock(file, async () => { const d = readJSON(file, fallback); const r = await change(d); writeJSON(file, d); return r; });
}

// Same tools the orchestrator agents use: SearXNG search + page fetch (Firecrawl scrape, plain fetch as fallback).
async function webSearch(query, limit = 6) {
  const r = await fetch(`http://searxng:8080/search?q=${encodeURIComponent(query)}&format=json`, { signal: AbortSignal.timeout(20000) });
  const d = await r.json();
  const out = (d.results ?? []).slice(0, limit).map((x) => ({ title: x.title ?? "", url: x.url, snippet: (x.content ?? "").replace(/\s+/g, " ").slice(0, 300) }));
  const extra = [...(d.answers ?? []).map((a) => (typeof a === "string" ? a : a.answer ?? "")), ...(d.infoboxes ?? []).map((b) => `${b.infobox ?? ""}: ${(b.content ?? "").slice(0, 300)}`)].filter(Boolean);
  return { results: out, extra };
}
async function webFetch(url, maxChars = 4000) {
  try {
    const r = await fetch("http://firecrawl-api:3002/v2/scrape", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, formats: ["markdown"], onlyMainContent: true }), signal: AbortSignal.timeout(45000) });
    const d = await r.json();
    const md = (d?.data?.markdown ?? "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\n{3,}/g, "\n\n");
    if (md.trim()) return md.slice(0, maxChars);
  } catch {}
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { "User-Agent": "Mozilla/5.0 WolfRidgeNPC" } });
    const html = await r.text();
    return html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, maxChars);
  } catch (e) { return `(could not fetch ${url}: ${e.message})`; }
}

module.exports = { log, sleep, withTimeout, readJSON, writeJSON, withLock, updateJSON, rcon, locate, chatLLM, firecrawlResearch, firecrawlSearch, webSearch, webFetch };
