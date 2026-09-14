# Wolf Ridge AI NPCs (ai-bots)

AI players for the family Minecraft server (Java 26.2 Fabric + Geyser for Bedrock). Each NPC is a real
mineflayer player driven by its own LLM. They share one "team brain": shared records, a scheduler, and rules.

**Read this first if you are an agent asked to tune, fix or extend the NPCs.**

## Who is who

| NPC | Model (config/npcs.json) | Role |
|---|---|---|
| Qwen | vLLM `qwen3.8-27b` (thinking disabled via `extraBody`) | Town reporter and financial advisor: status reports every 30 min and the Wolf Ridge Gazette every hour. Gives the boss advice at each review. |
| Laguna | Ollama `laguna-s-2.1:q4_K_M` on 192.168.3.13 | Gardener and farmer. Takes most chores and to-do jobs. |
| Gemini | litellm `gemini-3.8-flash-high` (`paid: true`; `behaviors.boss.model`) | Boss and mayor, main brain, setup/tuning engineer. Paid, so it runs one review per hour while humans are online (`review` task: asks Qwen and Laguna for advice, assigns to-do jobs, adjusts their agendas; takes a job itself only when a helper failed), plus whatever a player asks it directly. |

Humans: DaddyAbe79 (Abe, sleeps in Abe's House) and TardyBridge28 (Aiden, Bedrock, creative). Every human joining is made an operator.

## Stack

- Docker compose: `~/workspace/configfiles/stack/docker-compose.yml`. The services are `minecraft-java`, `geyser-standalone`, `viaproxy` and `ai-bots`.
- The bots speak MC 26.1 through ViaProxy to the 26.2 server. **After recreating `minecraft-java`, restart `viaproxy`**, or the bots can't reconnect.
- RCON goes through `lib/core.js` `rcon()`. It is serialized: never send parallel RCON on one connection.
- Secrets live in `/secrets/secrets.js` (RCON_PASSWORD, LITELLM_KEY). The user fills it by hand. Never write key values into files.
- Restart the bots: `cd ~/workspace/configfiles/stack && docker compose restart ai-bots`. Logs: `docker logs ai-bots`.
- Syntax check before restarting:
  `docker run --rm -v ~/containers/ai-bots:/app -v ~/containers/villager-bridge/secrets.js:/secrets/secrets.js:ro -w /app node:22-alpine sh -c 'for f in bots.js lib/*.js; do node --check $f || exit 1; done'`

## Code map

- `bots.js`: the AiBot class (connect, chat, builds, place/undo, farming). It wires every module together (`npcLib.init(...)`), plus the guardian loop and the join hook.
- `lib/npc.js`: shared NPC behaviors mixed into AiBot:
  - persona and prompt, `handleRequest`, deterministic keyword fallbacks
  - movement: `walkRoute`, `gotoArea`, doors, scaffolding, rescue
  - chores, crafting, carpentry, animals, beds
  - labels, city works tasks, to-do, news
  - EXTRA task handlers (the ACTION names)
- `lib/scheduler.js`: the only place that decides what NPCs do on their own:
  - hard limit of 1 self-started activity per NPC per 30 min
  - duties: mayor report, villager check, garden, animals, maintenance, carts, news, Gemini advice
  - night sleep, `admin.json` jobs, to-do pickup
- `lib/team.js`: roster, shared snapshot, work log (`work.json`), schedules (`team_state.json`).
- `lib/routes.js`: walk grid survey (`walkgrid.json`), A* planning, `paths.json`, `doors.json`.
- `lib/cityworks.js`: projects (`projects.json`), undo, new paths, reroutes, London street names (`streets.json`), direction signposts (`signposts.json`).
- `lib/labels.js`: door, street and signpost signs in one style (`labels.json`): dark oak, glowing yellow text.
- `lib/villagers.js` (`villagers.json`), `lib/animals.js` (`animals.json`), `lib/beds.js` (`beds.json`): registries.
- `lib/storehouse.js`, `lib/inventory.js`, `lib/crafting.js`: the central storehouse and recipes (no items from nothing unless confirmed or "fast").
- `lib/games.js` (soccer/tag), `lib/carts.js` (station carts and minecart chase).
- `lib/news.js`: the Wolf Ridge Gazette (`news.json`: issues, history, plaza lectern that restores itself).
- `lib/skills.js` + `skills/`: the shared skill library. It has one markdown file per skill (versioned, with sources and earlier versions) plus `skills/index.json`. Any NPC's `learn <topic>` researches the web (SearXNG plus page text) and adds or improves a skill for everyone.
- **Web tools** (`lib/core.js`): `webSearch` (SearXNG at `http://searxng:8080`) and `webFetch` (Firecrawl scrape, with plain fetch as a fallback). NPCs use them by replying `SEARCH: <query>` or `FETCH: <url>`.
- **File tools** (`lib/tools.js`): any NPC can `READ: <path>` inside ~/containers/ai-bots. On a player's direct request, an NPC can change rules with `SET: <json file> <dotted.key> = <value>` or `WRITE: <path>` + a code block (only in config/ and skills/). JSON is validated, the previous version is backed up to `config/backups/`, and everything is logged to `tools_audit.log`. Edits are refused once web content is part of the conversation. There is no shell access for NPCs.
- **Operations** (`lib/ops.js`, boss only, on a player's direct request): `OPS: <command>` with an allowlist.
  - status: server, bots, logs, ai/gpu (from vLLM /metrics and Ollama /api/ps)
  - jobs: census, inventory, survey, signposts, labels, maintenance, villagers, carts, news
  - control: reconnect <npc>, and restart bots (needs a player's yes)
  - It has no shell and no host access: arbitrary bash/python, host services and nvidia-smi were deliberately not given to the NPCs (they are chat-driven and read the web).
- **Shared files and contention:** all NPCs run in one Node process. Read-change-write on shared JSON must use `updateJSON(file, fallback, fn)` / `withLock(key, fn)` from `lib/core.js` (as done for paths.json, doors.json and skills/index.json). Writes are atomic (tmp file + rename).
- `lib/todo.js`: shared to-do list (`todo.json`). `lib/chatlog.js`: shared chat history (`chatlog.json`, bounded).
- `config/npcs.json`: the NPCs (model, roles, pet). Add `paid: true` for costly models.
- `config/behaviors.json`: all shared rules and settings:
  - personaRules, schedules, agenda, walls, main places
  - stations and carts, signposts, labels
  - humans (op, gamemode, beds), roles.mayor, advice
  - It is hot-reloaded.
- `config/areas.json`: rooms and floors of structures (science tower, mansion, Titanic decks...) with `via` walking points.

## How to operate

- **One-off job:** write `admin.json`, e.g. `{"jobs":[{"npc":"Laguna","type":"signposts"}]}`. The scheduler runs it within 20 s during daytime.
- **Test chat as a player:** `LINES='[["Laguna come here",15000]]'` with `node chattest.js`, run in a node:22-alpine container on the ai-bots network.
- **Rules the family asked for:**
  - walk, don't teleport, unless told
  - craft before summoning
  - never block doorways
  - labels in one style
  - Gemini only when needed
  - "stop" always stops
  - questions get answers, not builds
- **Every world change should be a project** (`CityWorks`), so it can be undone. After changes, refresh the labels and signposts.
- **Before claiming something works,** test it in-game and check `docker logs ai-bots`.

## Known rough edges

- The pathfinder treats doors as walls. NPCs open doors by command and step through (`passDoor`).
- Walking sometimes falls back to a short teleport hop. Hops are logged as "hopped".
- The first Gazette issues are dull (written before Qwen's empty-reply fix).
