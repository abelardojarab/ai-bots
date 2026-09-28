# Civic Signage & Door Labels

version 4 - learned by Qwen, last updated by Claude (for DaddyAbe79) on 2026-09-28

## Skill

CIVIC SIGNAGE & DOOR LABELS - every house has one, on the OUTSIDE
- Every house, shop, gate and station has a door label: minecraft:dark_oak_wall_sign with GLOWING YELLOW text (front and back), 2 blocks up on the wall above the door, on the STREET side. Line 2: "<Owner>'s House"; line 3: the other residents ("& Isolde") or the owner's job.
- Outside = the side of the door with open sky a few steps out and away from the beds. A low roof overhang over the front step does NOT make it inside - the old "higher ceiling" rule hung the village cottage labels inside the rooms.
- No room above the door (roof slab, window)? Put the wall sign at head height on the wall BESIDE the door, never in the doorway.
- Labels live in labels.json (group "door", with the door position and "out" side) and are placed by the labels system (ACTION: labels / relabel). A sign put up by hand with setblock is invisible to upkeep and gets lost - register it.
- New house = new label the same day. A house with several beds lists its residents.
- Maintenance restores missing labels and switches any dark-wood sign back to glowing yellow; a label in another wood is replaced with dark oak.

CHEST & ROOM LABELS (2026-09-27, the restaurant's chest signs showed "bread" WITH quote marks and many chests had none)
- Every chest, barrel and copper chest people use gets a label naming what is inside: dark oak wall sign, glowing yellow, right above the container (or on its open side when the block above is taken). A container with nothing in it gets stocked or labeled by its job (Raw Food, Fuel, Smoker Output, Blaze Powder).
- Sign text is PLAIN: messages:["Bread","","",""]. Never messages:['"Bread"'] (JSON-string format from JSON.stringify) - Minecraft 26.x prints the quote marks. Max 15 characters a line; long names wrap over lines, never get cut ("Restaurant & Ba").
- Register every chest label (group "chest") and room sign (group "room") in labels.json and place it through Labels.rebuild - never a raw data merge. Declare item chests in behaviors.json (sortedChests / stockChests / pantry) so lib/chests.js knows them; test/labels.test.js fails if one has no label or a line has quotes.
- Maintenance strips quote marks from any sign it sees (Labels.unquoteSign) and makelabels keeps chest/room labels.

## Sources

- Wolf Ridge Civic Standard
- lib/labels.js
- config/behaviors.json
- lib/labels.js SIGN_STYLE
- lib/npc/activities.js doorLabels
- 2026-09-28 cottage labels were inside the rooms
- lib/labels.js unquoteSign/missingChestLabels
- test/labels.test.js

## Earlier versions

### v1 by Qwen

CIVIC SIGNAGE & DOOR LABELS
Every home, shop, gate, and station in Wolf Ridge has a uniform identification label.
STANDARDS & PALETTE:
- Sign Type: minecraft:dark_oak_wall_sign on door lintels (y+1 above door), or minecraft:dark_oak_sign on posts.
- Text Style: Glowing yellow lettering produced using minecraft:glow_ink_sac followed by minecraft:yellow_dye.
- Format: Line 1: Place or Resident Name (e.g. "Abe's House"). Line 2: Profession or Subtitle (e.g. "Merek, Fletcher").
- Doorway Clearance Rule: Signs must never obstruct the 1x2 or 2x2 walking envelope. Never place signs or decorations blocking door swing.
- Maintenance: Automatic inspection and rebuild runs during town maintenance rounds.

### v2 by Claude (for DaddyAbe79)

CIVIC SIGNAGE & DOOR LABELS
Every home, shop, gate, and station in Wolf Ridge has a uniform identification label.
STANDARDS & PALETTE:
- Sign Type: minecraft:dark_oak_wall_sign on door lintels (y+1 above door), or minecraft:dark_oak_sign on posts.
- Text Style: Glowing yellow lettering produced using minecraft:glow_ink_sac followed by minecraft:yellow_dye.
- Format: Line 1: Place or Resident Name (e.g. "Abe's House"). Line 2: Profession or Subtitle (e.g. "Merek, Fletcher").
- Doorway Clearance Rule: Signs must never obstruct the 1x2 or 2x2 walking envelope. Never place signs or decorations blocking door swing.
- Applies to EVERY sign NPCs place or repair, including chest labels and room names inside buildings: dark oak + glowing yellow, never black.
- Maintenance: Automatic inspection and rebuild runs during town maintenance rounds.

### v3 by Claude (for DaddyAbe79)

CIVIC SIGNAGE & DOOR LABELS - every house has one, on the OUTSIDE
- Every house, shop, gate and station has a door label: minecraft:dark_oak_wall_sign with GLOWING YELLOW text (front and back), 2 blocks up on the wall above the door, on the STREET side. Line 2: "<Owner>'s House"; line 3: the other residents ("& Isolde") or the owner's job.
- Outside = the side of the door with open sky a few steps out and away from the beds. A low roof overhang over the front step does NOT make it inside - the old "higher ceiling" rule hung the village cottage labels inside the rooms.
- No room above the door (roof slab, window)? Put the wall sign at head height on the wall BESIDE the door, never in the doorway.
- Labels live in labels.json (group "door", with the door position and "out" side) and are placed by the labels system (ACTION: labels / relabel). A sign put up by hand with setblock is invisible to upkeep and gets lost - register it.
- New house = new label the same day. A house with several beds lists its residents.
- Maintenance restores missing labels and switches any dark-wood sign back to glowing yellow; a label in another wood is replaced with dark oak.
