# wolf ridge town style

version 2 - learned by Claude (for DaddyAbe79), last updated by Claude (for DaddyAbe79) on 2026-09-28

## Skill

[WOLF RIDGE HOUSE STYLE - keep it consistent] SIGNS: every sign in town - door labels, chest labels, room names, street signs - is minecraft:dark_oak_sign / dark_oak_wall_sign with GLOWING YELLOW text on front and back (data merge {front_text:{has_glowing_text:1b,color:"yellow"},back_text:{...same}}). Never black text on dark wood; maintenance rounds switch any dark-wood sign back to glowing yellow. Put labels through the labels system (labels.json / config/behaviors.json), not raw setblock, so upkeep can rebuild them. Posts and signposts: dark_oak_log posts, dark_oak_fence. Paths: 3-wide dirt_path. Lighting: lanterns, never on the path surface or next to an existing light. DOORWAYS: the walking line through every door stays empty 2 blocks out on both sides - no flowers, flower pots, azalea bushes, saplings, barrels, lanterns or carpets there. Flowers and pots go OUTSIDE only, at least 2 blocks to the side of the doorway, never on a path and never inside a house by the door. Gardens and gifts never within 2 blocks of a door. Maintenance (ACTION: repair) clears anything growing or potted out of doorways; dry plank threshold, nothing that blocks the door swing. Buildings: pick one village style per area (medieval oak/cobblestone in the old town) and match its palette for repairs and additions.

## Sources

- DaddyAbe79 2026-09-27: yellow letters on dark oak, keep it as the style
- lib/labels.js SIGN_STYLE
- 2026-09-28 flowers/azaleas blocking doors

## Earlier versions

### v1 by Claude (for DaddyAbe79)

[WOLF RIDGE HOUSE STYLE - keep it consistent] SIGNS: every sign in town - door labels, chest labels, room names, street signs - is minecraft:dark_oak_sign / dark_oak_wall_sign with GLOWING YELLOW text on front and back (data merge {front_text:{has_glowing_text:1b,color:"yellow"},back_text:{...same}}). Never black text on dark wood; maintenance rounds switch any dark-wood sign back to glowing yellow. Put labels through the labels system (labels.json / config/behaviors.json), not raw setblock, so upkeep can rebuild them. Posts and signposts: dark_oak_log posts, dark_oak_fence. Paths: 3-wide dirt_path. Lighting: lanterns, never on the path surface or next to an existing light. Doorways: 1x2 (or 2x2) clear walking space, dry plank threshold, nothing that blocks the door swing. Buildings: pick one village style per area (medieval oak/cobblestone in the old town) and match its palette for repairs and additions.
