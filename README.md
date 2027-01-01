# Wolf Ridge AI NPCs (ai-bots)

AI players for the family Minecraft server (Java 26.2 Fabric + Geyser for Bedrock). Each NPC is a real
mineflayer player driven by its own LLM. They share one "team brain": shared records, a scheduler, and rules.

**Read this first if you are an agent asked to tune, fix or extend the NPCs.**

## Who is who

| NPC | Model (config/npcs.json) | Role |
|---|---|---|
| Qwen | `qwen3.8-27b` (vLLM; thinking disabled via `extraBody`) | Town reporter and financial advisor: status reports every 30 min and the Wolf Ridge Gazette every hour. Gives the boss advice at each review. |
| Mistral | `mistral-5-nano` (vLLM on ubuntu03; `reasoning_effort` low, `thinkingTokens`) | Gardener and farmer. Takes most chores and to-do jobs. |
| Glimmer | `muse-glimmer-1.5-ubuntu06` (llama.cpp on ubuntu06's RTX 3090; `reasoning_effort` low, `thinkingTokens`) | Builder and repairer: lights, paths, repairs, mining. Advises the mayor every 6 hours (`behaviors.advice`). Shares Gemini's house. |
| Gemini | `gemini-3.1-pro-preview`, which falls back to other models (`thinkingTokens`; `paid: true`; `behaviors.boss.model`) | Boss and mayor, main brain, setup/tuning engineer. Paid, so it runs one review per hour while humans are online (`review` task: asks Qwen, Mistral and Glimmer for advice, assigns to-do jobs, adjusts their agendas; takes a job itself only when a helper failed), plus whatever a player asks it directly. |

The models are litellm names (`~/containers/litellm/config.yaml`): every NPC reaches its model through litellm.

Humans: DaddyAbe79 (Abe, sleeps in Abe's House) and TardyBridge28 (Aiden, Bedrock, creative). Only the names in `config/behaviors.json` `humans.operators` are made operators when they join and can give the bots orders on the message board (`lib/operators.js`). In chat and by `/tell` the bots obey them and BotBuilder, the Minecraft MCP's player. Bedrock players and the MCP come in through ViaProxy: a login with an operator's name or as BotBuilder from another address is kicked (`lib/loginguard.js`). When the two addresses cannot be compared, BotBuilder is kicked and an operator is let in. Anyone else gets a friendly answer and nothing more. `/op` alone does not make the bots obey a player: add the name to the list (it is read again within seconds).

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
  - duties: mayor report, villager check, garden, animals, maintenance, carts, news, the adviser's advice to the mayor
  - night sleep, `admin.json` jobs, to-do pickup
- `lib/team.js`: roster, shared snapshot, work log (`work.json`), schedules (`team_state.json`).
- `lib/routes.js`: walk grid survey (`walkgrid.json`), A* planning, `paths.json`, `doors.json`.
- `lib/floatingdecor.js`: decorations that float (a lantern, chain, lamp or rod
  with nothing holding it); the maintenance round takes them down, turns a
  lantern to a block on its other side or hangs it back on chains.
- `lib/cityworks.js`: projects (`projects.json`), undo, new paths, reroutes, London street names (`streets.json`), direction signposts (`signposts.json`).
- `lib/citystyle.js`: the city's look (`cityStyle`: a San Francisco, London and
  Portland mix) in the persona and design prompts.
- `lib/labels.js`: door, street and signpost signs in one style (`labels.json`): dark oak, glowing yellow text.
- `lib/libraryfloors.js`: the library tower's named floors and topics
  (`libraryFloors`); the villager check (`lib/villagers.js`) keeps one librarian
  beside a lectern on each.
- `lib/villagers.js` (`villagers.json`), `lib/animals.js` (`animals.json`), `lib/beds.js` (`beds.json`): registries.
- `lib/storehouse.js`, `lib/inventory.js`, `lib/crafting.js`: the central storehouse and recipes (no items from nothing unless confirmed or "fast").
- `lib/games.js` (soccer/tag at the stadium; `waterslide`/`swim` at Graywolf Lodge: the NPC climbs the tower stairs, rides the flume into the pool and climbs out at the south rim; sets `playing` so the stuck-rescue leaves it alone), `lib/carts.js` (station carts and minecart chase).
- `lib/gates.js`: the redstone gates of the city wall
  (`config/behaviors.json` `gates`): an NPC presses the button beside a
  shut gate, walks through and shuts it again; `ACTION: gate` works one.
- `lib/mineline.js`: the train to the mine (`config/behaviors.json`
  `mineLine`): city, Mining Company, mine and the end of the upper tunnel.
  Mining trips there and walks to the company take it.
- `lib/tunnel.js`: the floor, cave fences, lights and rails that a mining
  trip sets in each cell of the mine's tunnels.
- `lib/deepzones.js`: places where an NPC is meant to be deep underground
  (`config/behaviors.json` `deepZones`), such as a mine stair; the rescue round
  does not take it home as fallen there (water, death and stuck rescues still
  apply).
- `lib/npc/wayfinding.js`: **reaching places without a path, and leisure.** `walkRoute` still prefers the city paths; when the pathfinder can't reach a waypoint, `reachSmart` looks around (stairs, ladders, gates, water), climbs the nearest feature toward the target, tries reachable stepping stones, swims, and only in creative as a last resort scaffolds; a free model may give one hint. Working routes are remembered per destination in `routes_learned.json` and reused; failures become lessons. Teleport hops only happen after all of that. `leisure()` (ACTION: relax, and the agenda picks it instead of wandering with `behaviors.leisure.chance`) takes an NPC to a rest spot from `config/behaviors.json` `leisure.spots` (hot tub, stadium stands, deck chairs, lobby fireplace, Titanic promenade), sits/soaks for `leisure.minutes`, then returns.
- `lib/nation.js`: the **nation dashboard** (citizens, jobs, beds, landmarks, skills, work per day, lessons) and the national goals from `config/behaviors.json` `nation`. Every NPC's prompt carries the next national goal; the mayor's review gets the full dashboard plus the lessons; players can ask "state of the nation" or use `ACTION: nation`.
- `lib/automation.js`: which machines, golems and villagers already work for
  the town, and the chores done by hand that a machine could take over.
- `lib/machines.js` (`machines.json`): reads the redstone machine records
  and refuses any check that is not a read-only `execute`. `checkAll()` runs
  the checks through RCON and writes the results to `machine_tests.json`.
- `lib/events.js` also has `startStadiumFireworks` (ACTION: event fireworks) and `goalFireworks`; soccer launches rockets on every goal and a show at full time.
- `lib/lessons.js` (`lessons.json`): **learning from failure.** Every failed/blocked/stopped task and every stuck-rescue becomes a one-line lesson written by the NPC's LLM ("When <situation>, <do this instead>"), shared by all NPCs, deduplicated (repeats raise the count), with a success/failure track record per task type. Relevant lessons go into every NPC's prompt before it decides what to do; lessons seen 3+ times are distilled hourly into the shared skill library as `lessons <type>`. Players can ask "what did you learn from your mistakes" or use `ACTION: lessons`.
- `lib/playerbuilds.js` (`player_builds.json`): **learning from the
  players.** The NPCs watch the blocks placed near them; a block that
  appears next to a human player holding it is taken as theirs. One
  player's placements less than 3 minutes apart and within 20 blocks
  make a build session; each finished one of 8 blocks or more becomes a
  note (where, its 12 most used blocks, size, stairs, fences, lanterns
  and the like, and whether it is a path, building or decoration). The
  60 newest notes are kept. A design (`ACTION: design`) gets up to
  3 of them, its own kind first, and the mayor's review up to 3, newest
  first.
- `lib/librarians.js`: a floor's librarian greets a player who comes to its
  floor and answers questions about the floor's topic and the city.
- `lib/landoffice.js`: **the mayor's land office.** Before a bot designs a
  building it reserves a plot here (`config/behaviors.json` `land`): free,
  level ground clear of claims, pens, gates and players' builds. The design
  must fit the plot, and no two bots get the same one. With no free plot the
  job fails with "no free site for ..." before a design is made.
- `lib/npc/expansion.js`: **more land.** After `land.refusals` (3) such
  failures the mayor decides whether the city grows into one of
  `land.districts`; `land` in `state.json` has those added. Bots then get
  plots there, the road map covers it and jobs that waited go on. Mob hunts
  and the maintenance rounds stay inside the old limits. By hand: an
  `expand` job for the mayor in `admin.json`.
- `lib/news.js`: the Wolf Ridge Gazette (`news.json`: issues, history, plaza lectern that restores itself). The lectern book command is trimmed to fit RCON's ~1446-byte packet limit (an oversized command never gets an answer and stalls every other RCON command for 8 s); a failed restore backs off for 30 min.
- `lib/mapview.js` (`mapview.json`): the mayor's look at the city from
  above. Every `mapView.everyHours` (`config/behaviors.json`) it gets a
  picture from the minecraft-map MCP server, its model notes what would
  make the city more realistic, and the reviews turn that into projects.
- `lib/buildresearch.js` (`build_research.json`): the mayor's build research; it
  compares a city building with players' builds online and proposes upgrades,
  which join the mayor's project queue. A `buildResearch` block in
  `config/behaviors.json` sets `everyHours` and `targets`
  (`{ place, kind }`); without it, it is off. Leave it off: no bot action
  changes a building that exists yet, so an upgrade would go up
  beside it, if at all.
- `lib/skills.js` + `skills/`: the shared skill library. It has one markdown file per skill (versioned, with sources and earlier versions) plus `skills/index.json`. Any NPC's `learn <topic>` researches the web (SearXNG plus page text) and adds or improves a skill for everyone.
- **Web tools** (`lib/core.js`): `webSearch` (SearXNG at `http://searxng:8080`) and `webFetch` (Firecrawl scrape, with plain fetch as a fallback). NPCs use them by replying `SEARCH: <query>` or `FETCH: <url>`.
- **File tools** (`lib/tools.js`): any NPC can `READ: <path>` inside ~/containers/ai-bots. On a player's direct request, an NPC can change rules with `SET: <json file> <dotted.key> = <value>` or `WRITE: <path>` + a code block (only in config/ and skills/). JSON is validated, the previous version is backed up to `config/backups/`, and everything is logged to `tools_audit.log`. Edits are refused once web content is part of the conversation. There is no shell access for NPCs.
- **Operations** (`lib/ops.js`, boss only, on a player's direct request): `OPS: <command>` with an allowlist.
  - status: server, bots, logs, ai/gpu (from vLLM /metrics)
  - jobs: census, inventory, survey, signposts, labels, maintenance, villagers, carts, news
  - control: reconnect <npc>, and restart bots (needs a player's yes)
  - It has no shell and no host access: arbitrary bash/python, host services and nvidia-smi were deliberately not given to the NPCs (they are chat-driven and read the web).
- **Shared files and contention:** all NPCs run in one Node process. Read-change-write on shared JSON must use `updateJSON(file, fallback, fn)` / `withLock(key, fn)` from `lib/core.js` (as done for paths.json, doors.json and skills/index.json). Writes are atomic (tmp file + rename).
- **Local data (not in git):** the town's state lives in JSON files at the top level (`projects.json`, `todo.json`, `labels.json`, `places.json`, `villagers.json` and the others listed in `.gitignore`) and in `skills/`. The bots rewrite them while they run, so they are not tracked.
  - The files on this machine are the only current copy. Back them up before risky work: `tar czf backups/town-data-$(date +%F).tgz --exclude='package*.json' *.json skills`.
  - Git overwrites ignored files without asking. A checkout, rebase or bisect onto a commit older than the one that stopped tracking them replaces them with old copies, and coming back deletes them. Do history work in a separate `git worktree`, or back up first.
  - Their last tracked state is commit f031ec7. To restore one file, stop the bots, then `git show f031ec7:places.json > places.json.tmp && mv places.json.tmp places.json`.
  - A fresh clone starts with none of them, and the modules that read them start with no data.
  - `config/` stays tracked, but the bots can edit it (`SET:`/`WRITE:`). Commit their changes or revert them before pushing.
  - `floorplans/` is tracked too, and an NPC that maps a building rewrites its plan. Commit or revert that as well.
- **Stuck NPCs** (`lib/pathfix.js`, `lib/npc/pathrepair.js`): a stuck NPC is put near where it was going, and sent home when that did not help twice or no street is near. The spots an NPC could not walk to are kept in `pathfixes.json` (the 200 that failed last). The adviser looks at one every `pathFixMinutes` (20): why, and which place beside it can be reached; all NPCs then use that. A spot that can be reached after all keeps the place the adviser walked from, and NPCs that cannot find the way go by it. What it cannot solve the mayor tries at its review; after that, or after two fixes that did not last, NPCs hop past the spot for three days and the mayor names it to the players. By hand: a `pathfix` job in `admin.json`.
- **To-dos in several steps** (`lib/npc/todosteps.js`): after each step of a
  to-do that is written as a sentence, the NPC's own model sees what the steps
  did and what is around it. It names the next action, or says that the job is
  done or impossible; five steps at most. A step that only gave an excuse is
  "nothing" in the work log. A "build" step becomes a design at the spot that
  the to-do names, unless the to-do names that style.
  A bare command ("smelt") and the paid mayor's own to-dos have one step.
- **Pets** (`lib/pets.js`): up to five per NPC, in the team `npc_pets`, which minecarts do not take up. Any more sit at home with the tag `npc_pet_spare`.
- **Animal pens** (`lib/pens.js`, `behaviors.animalPens.pens`): every kind has its pen (chickens and horses share one), with a gate to the street. Every `penCheckMinutes` (2), and on the pen patrol, fences and gates are set right, a gate left open is shut, what animals climb out over is taken away, and every animal is brought to its pen.
- **Doors and fence gates** (`doorAssist()` in `lib/npc/movement.js`): NPCs plan their way through both, open what is in front of them, and shut a gate right behind them.
- **Misplaced blocks** (`lib/strayblocks.js`): the maintenance round takes away the soil that endermen dropped on floors, roofs and streets, and soil or workstations right before or behind a door. By hand: a `strays` job in `admin.json`.
- **Town guard** (`lib/golems.js`, `behaviors.defense`): iron golems with the tag `town_guard` at posts, and patrols that go where endermen dropped the most blocks. The adviser musters them every `guardMinutes` (15), at night the scheduler. A lost one is replaced with 36 iron from the storehouse. By hand: a `guard` job.
- **The mayor as teacher** (`lib/mayorhelp.js`, `lib/lessons.js`): an NPC
  whose kind of job fails twice in 3 hours asks the mayor, at most
  `boss.helpPerDay` times a day for all (`askmayor` asks by hand). The
  answer, and what the review finds in how jobs went, become rules in
  `lessons.json` that every NPC's prompt has.
- **Ideas from the internet** (`lib/ideas.js`, `ruleIdeas`): before the
  mayor answers, the adviser's free model looks the problem up in the
  Minecraft Wiki and mineflayer's issues. Once a week the mayor compares its
  rules with projects on GitHub (`improverules` does it by hand); ideas that
  need new code are kept in `state.json` as `codeIdeas`.
- **Stock keeper** (`lib/stock.js`, `lib/npc/stockkeeper.js`): the NPC in
  `roles.stockKeeper` counts the storehouse every `schedules.stockMinutes`
  by day and tells the mayor what is below the amounts in `stockLevels`.
  The mayor sends helpers for it, as the adviser's free model drafts it
  (`lib/npc/delegate.js`): they mine, smelt, milk, shear, bake, farm or
  fish. What no job brings is only reported. The `keepstock` job starts it
  by hand.
- **Night** (`lib/npc/nightrest.js`): what bedtime interrupts goes on in the morning. A building waits at its next block; other jobs are kept as `overnight` in `state.json`, except the scheduler's own rounds (pen patrol, farm...), which come up again when they are due. A player's request wakes an NPC, which does it first.
- **Long nights** (`lib/nightwatch.js`): while a player is awake the NPCs' sleep does not skip the night. It ends when all players are in bed (looked at every 20 seconds), or at its own time.
- **Holidays** (`lib/holidays.js`, `behaviors.holidays`): when a holiday in the list begins the mayor puts a centrepiece near the plaza and small things beside the lamp posts, and takes them down when it is over. `holiday` in `state.json` has every block set; only those still there are removed. By hand: a `holiday` job.
- **Welcome** (`lib/welcome.js`): by day a free NPC goes to a player who came to the server, or came back after half an hour, and greets them. `visitors` in `state.json` has when each player was last there.
- `lib/todo.js`: shared to-do list (`todo.json`). `lib/chatlog.js`: shared chat history (`chatlog.json`, bounded).
- **Chat or routine log** (`lib/npc/speech.js`): the chat has what the players asked for, answers, danger warnings, the Gazette, visits and the mayor's review. What the NPCs report about their own chores goes to `routine.log` (`tail -f routine.log`), which rotates at 1 MB and keeps 5 old files (`lib/routinelog.js`). The mayor audits it in every review and tells its findings in the check-in.
- `config/npcs.json`: the NPCs (model, roles, pet). Add `paid: true` for costly models.
- `config/behaviors.json`: all shared rules and settings:
  - personaRules, schedules, walls, main places
  - agenda: each NPC's day. The mayor's plans go over it: `agenda.json`
  - cityStyle: the cities the town's look mixes and the blocks for each
  - stations and carts, signposts, labels
  - automationPlans: machine designs the mayor can propose
  - deepZones: boxes where an NPC may stay deep underground
  - humans (op, gamemode, beds), roles.mayor, roles.stockKeeper,
    stockLevels, advice
  - libraryFloors: the library tower's floors, names, topics and librarian
    summons
  - It is hot-reloaded.
- `config/areas.json`: rooms and floors of structures (science tower, mansion, Titanic decks...) with `via` walking points.

## How to operate

- **One-off job:** write `admin.json`, e.g. `{"jobs":[{"npc":"Mistral","type":"signposts"}]}`. The scheduler runs it within 20 s during daytime.
- **Spare workstations:** the job `{"npc":"Mistral","type":"tidystations","stations":[[x,y,z]]}` puts the listed ones into the storehouse, except any in use, and writes an undo file to `backups/`.
- **Test chat as a player:** `LINES='[["Mistral come here",15000]]'` with `node chattest.js`, run in a node:22-alpine container on the ai-bots network.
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
- Bedrock chat: since Geyser 2.11.3-b1243 with Bedrock 26.51 (protocol 2193) plain chat from Bedrock players is dropped ([GeyserMC#6715](https://github.com/GeyserMC/Geyser/issues/6715)); NPCs also listen to whispers, so `/tell <npc> <message>` works meanwhile.
- City decor (2026-09-16, RCON fills, not CityWorks projects): Great Wolf Lodge style interior in Graywolf Lodge; stadium south floodlights, rail lanterns, banners, scoreboard on the lodge wall, dugouts, corner flags; Titanic rail lanterns, lit portholes, deck chairs, lifeboats, funnel smoke, flags, quay lights; 3 food carts by the plaza at (20,26), (6,22), (23,32). A street-lamp pass was placed and fully removed again the same day (it ignored existing lights and the real road width).
- Graywolf Lodge water park (2026-09-16): pool basin x -15..15, z 111..129, water y64..68; slide platforms at x=+-22..28, y81, z108..116 (stairs at x=+-26..27 from z=128 up to z=117), doorway (+-22, 81, 111), flume along z=109 into the pool. Built with RCON fills, not a CityWorks project; the before-snapshot is `backups/lodge_before_2026-09-16.json`.
