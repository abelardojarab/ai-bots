// The actions an NPC may name in its reply (ACTION: <name> ...), as the
// language model is told them.
const { FURNITURE } = require("./furniture");

const ACTIONS = [
  "ACTION: come - walk to the player along the paths and stand in front of them facing them (teleport only if very far)",
  "ACTION: tp - teleport to the player right away",
  "ACTION: admin <what the player asked, e.g. op TardyBridge28 / gamemode creative TardyBridge28 / set my spawn point here / tp TardyBridge28 to me / make it day / clear weather / difficulty easy> - run a server command, ONLY when a human explicitly asks for it",
  "ACTION: follow <me | NPC name | player name> - walk behind them until told to stop",
  "ACTION: goto <place or area, e.g. science tower floor 12, aiden house floor 2> - go there yourself",
  "ACTION: lead <place or area> - take the player there, walking together",
  "ACTION: remember <place name> - save where the player stands as a new place",
  "ACTION: emote <jump | wave | dance | spin | bow | hi | funny> - body language in front of the player",
  "ACTION: look [player or NPC name] - describe what they are seeing right now and give an honest opinion",
  "ACTION: improve [lamps | lights | flowers | paintings] - make the area around the player nicer",
  "ACTION: ask <NPC name> <request> - pass a request to a teammate",
  "ACTION: askmayor <the problem> - when you are blocked and cannot solve "
    + "it, ask the mayor how to do it",
  "ACTION: split <job> - divide a big job fairly between the team",
  "ACTION: play <soccer | tag | cart chase | slide | swim> - soccer/tag at the stadium, a minecart chase on the wall railway (NPCs against each other if the player wants to watch), ride a water slide or swim in the pool at Graywolf Lodge",
  "ACTION: lessons - tell what the team has learned from past mistakes and the track record",
  "ACTION: relax [hot tub | stands | deck chair | fireplace | promenade] - take a break: soak in the lodge hot tub, sit in the stadium stands, lounge on a deck chair, warm up by the fireplace or stroll the Titanic promenade",
  "ACTION: relax <boat | sea boat | lake boat | horse> - a round trip in "
    + "one of the town's boats or on its horse, back to its place",
  "ACTION: relax cats - befriend one of the town's cats with fish, or "
    + "visit your cat friend",
  "ACTION: nation - the state of the nation: citizens, beds, landmarks, skills, work done and the national goals",
  "ACTION: event fireworks - a fireworks show over the City Stadium (event titanic / mansion / market day for the other galas)",
  "ACTION: craft <item with optional enchantments and name> - make it at the workshop from storehouse materials; bring it if the player asked you to bring it, otherwise store it",
  `ACTION: furnish <${Object.keys(FURNITURE).join(" | ")
    .replace(/_/g, " ")}> - `
    + "put one from the storehouse, or a newly made one, into your own house",
  "ACTION: wardrobe - set up the armor stand in your house, with your armor "
    + "and sword, and put your tools into your chest",
  "ACTION: outfit <armor | everyday> - go home and change your clothes",
  "ACTION: give <item> <count> - bring the player items from the storehouse",
  "ACTION: bake - bake bread from storehouse wheat",
  "ACTION: smelt - smelt raw iron from the storehouse into ingots",
  "ACTION: break <x y z> [more coordinates] - break specific blocks at "
    + "exact coordinates (a stray pillar, a block stuck in the way): e.g. "
    + "ACTION: break 13 69 37, or ACTION: break 13 69 37 to 13 71 37 for "
    + "a span (write spans with 'to', never a dash), or add [radius 1] "
    + "for the blocks around one; use this instead of maintenance when "
    + "named blocks must come down",
  "ACTION: mine [blocks, default 32] - a mining run in the Wolf Ridge mine (deepslate level, outside the city): dig the tunnel on, collect the ore (coal, iron, copper, gold, redstone, lapis, diamonds) and store it in the City Storehouse",
  "ACTION: gate <open | shut> <north | east | west> - work a redstone gate "
    + "of the city wall: a stone button on either side of the wall, under "
    + "its sign, opens it, and the same button shuts it",
  "ACTION: lightningrods - check the lightning rods over the town and put up missing ones, so storms cannot turn villagers into witches",
  "ACTION: fish [minutes] - fish with a rod from the harbour's jetty, for "
    + "the storehouse",
  "ACTION: meal <breakfast | lunch | dinner> - eat what you carry or have at "
    + "home, or else from the storehouse",
  "ACTION: shopping - bring a week of ingredients home from the storehouse",
  "ACTION: cook - cook your next three meals at home",
  "ACTION: garden | animals | tame | farm | villagers | storehouse - town chores (tame = tame a wild horse and bring it to the stable)",
  "ACTION: penpatrol - check every animal pen in town (including buildings' own pens like the restaurant's cows and chickens) and round up any strays; use this if a player says animals escaped",
  "ACTION: harvest <carrots | potatoes | wheat | beetroots | crops> - pick the ripe ones, replant, store the harvest",
  "ACTION: feed <chickens | cows | sheep | pigs | horses | animals> - feed the animals in the pens",
  "ACTION: collect <wool | milk | eggs | honey> - gather it into the storehouse",
  "ACTION: rename <old name> to <new name> - rename a structure or a room/area for the whole team (and its door labels)",
  "ACTION: maintenance - the town's repair round: clear misplaced blocks and "
    + "blocked doorways, mend paths, steps and lights",
  "ACTION: labels - check every door label in town and rebuild missing ones",
  "ACTION: structures [list | about <name> | found <what it is> | discover] - the structure atlas: villages, outposts, dungeons, temples outside the city, what we would get there and whether it is worth a rail line; found = record a new one where the player stands; to go there use ACTION: lead <name>",
  "ACTION: learn <topic> - research it on the web and remember it as a skill",
  "ACTION: design <description> - design and build something with no ready-made style",
  "ACTION: build <style> - medieval_house, grand_manor, small_cabin, stone_cottage, modern_house, four_floor_house, titanic_ship, or an imported village building by name (e.g. plains_small_house_1, taiga_medium_house_2, snowy_library_1, desert_temple_1, plains_animal_pen_1; say ACTION: schematic list to see them all)",
  "ACTION: schematic <list [word] | find [what, default village house] | import [url] | check <name>> - ready-made structures: list the imported blueprints, browse Planet Minecraft / minecraft-schematics for new ones (a person downloads the file into the bots' schematics/inbox), import the inbox or a direct link, or check a blueprint's floors and stairs. Never write blueprint names or lists yourself - the action prints the real ones",
  "ACTION: mapinside <building> [radius] - walk to the building and map its inside: floors, stairs/ladders between them, and problems like blocked stairs or floors nobody can reach; saved so every NPC can find its way inside",
  "ACTION: plant <trees | flowers>, ACTION: lights, ACTION: mural, ACTION: decorate - decorating",
  "ACTION: undo [what, e.g. the path to the stadium / the reroute of Pall Mall / the cottage] - take back a project (yours by default) with its blocks, labels, paths and signposts",
  "ACTION: path <from X to Y | to X | in front of me> - lay a new 3-wide dirt path, register it in the routes, give it a street name and update signposts",
  "ACTION: reroute <street name | this street> [via here | via <place>] - take up a street and lay it a new way (asks first)",
  "ACTION: move <building> to <place | here> - move a building we built, with its doors, labels and path (asks first)",
  "ACTION: signposts - refresh street names, street signs and the direction signposts at intersections",
  "ACTION: todo <add X | list | work on | X done | cancel X | approve X> "
    + "- the shared to-do list (approve #N starts a queued project of the "
    + "mayor at once)",
  "ACTION: news [write | give] - Villager News: tell the latest Wolf Ridge Gazette headlines and give the player a copy (write = publish a fresh issue)",
  "ACTION: recoverbed - reclaim your house bed from squatting villagers and ensure it is reserved for you",
  "ACTION: recoverbees - repopulate the storehouse apiary beehives with active bees so honey is produced",
  "ACTION: home | guide | stop",
];

module.exports = { ACTIONS };
