# village schematics import

version 1 - learned by Claude (for DaddyAbe79), last updated by Claude (for DaddyAbe79) on 2026-09-27

## Skill

[READY-MADE VILLAGE BUILDINGS] Before designing a house from scratch, check the blueprint library: ACTION: schematic list [word] (152 vanilla village buildings in 5 styles - plains oak/cobblestone, taiga spruce, snowy spruce+packed ice, savanna acacia+terracotta, desert sandstone - houses small/medium/big, library, temple, smiths, butcher, fletcher, cartographer, stables, animal pens, farms). Build one with ACTION: build <name>, e.g. build plains_small_house_3; it gets a site, a claim and undo like any build. Keep one style per street (don't mix desert with snowy next door). NEW ONES: ACTION: schematic find <what> browses Planet Minecraft and minecraft-schematics.com and gives links - those sites block bots, so a person downloads the .schem/.litematic/.nbt (or a Bedrock .mcstructure from the iPad app) into schematics/inbox, then ACTION: schematic import. Import rejects anything over 48 blocks a side or 15000 blocks, drops lava/tnt/command blocks/water, and reports floors and stair problems - read that report before building. ACTION: schematic check <name> shows it again.

## Sources

- lib/schematics.js
- schematics/vanilla (server jar village templates)