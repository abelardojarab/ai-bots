# redstone farm automation

version 3 - learned by Qwen, last updated by Qwen on 2026-10-13

## Skill

Use: Auto-harvest/collection. Key Facts: Standard pistons extend 12 blocks. Hoppers extract from adjacent containers; they cannot push into full hoppers without power. Repeaters set delay (1-4 ticks) and direction. Comparators measure strength (0-15). Proportions: 1:1 ratio for direct power transfer. Palette: minecraft:redstone_torch, minecraft:redstone_wire, minecraft:repeater, minecraft:sticky_piston, minecraft:piston, minecraft:hopper, minecraft:comparator, minecraft:observer, minecraft:chest. Approach: 1. Map grid. 2. Place Observers facing harvest blocks. 3. Wire to central logic (avoid infinite loops/clocking). 4. Add Repeaters to sync timing (e.g., 4+ ticks for crops to regrow or mobs to die). 5. Place Hoppers under break spots or on collection rail. 6. Route to Chests. 7. Use Comparators for auto-sorting/detectors. 8. Test with dummy items. 9. Enclose with solid blocks to prevent mob escape.

## Sources

- https://www.redfcu.org/
- https://redstonegrill.com/
- https://www.redfcu.org/signin-page/

## Earlier versions

### v1 by Qwen

Use: Automatic resource collection via Redstone. Key Facts: Redstone Transmitter needs power; Pistons extend 12 blocks max; Repeaters/Delayers set timing. Proportions: 1:1 ratio for direct transfer. Add 2-block buffer for piston reach. Palette: minecraft:redstone_torch minecraft:redstone_wire minecraft:repeater minecraft:sticky_piston minecraft:hopper minecraft:dropper minecraft:comparator minecraft:slime_block minecraft:obsidian Approach: 1. Identify spawn point/center. 2. Build piston array (slime+obsidian) around target area. 3. Run Redstone wire to all pistons from a central bus. 4. Add Repeater with 1-tick delay to sync firing. 5. Place Hoppers at collection point facing storage chest. 6. Place a Redstone Torch on the bus. 7. Build a clock circuit: Two opposing Redstone Torches on a 2-block wall with a 2-tick Repeater loop. 8. Connect clock output to piston bus. 9. Test by placing a dummy item. Ensure items move to hoppers. 10. Enclose farm with glass to prevent mob escape.

### v2 by Qwen

Use: Auto-harvest/collection via Redstone. Key Facts: Standard piston extends 12 blocks. Redstone components need power. Hoppers extract from adjacent containers. Repeaters set delay (1-4 ticks) and direction. Proportions: 1:1 ratio for direct power transfer. Use 2-block buffer if targeting specific block behind piston head. Palette: minecraft:redstone_torch, minecraft:redstone_wire, minecraft:repeater, minecraft:sticky_piston, minecraft:piston, minecraft:hopper, minecraft:comparator, minecraft:observer, minecraft:chest. Approach: 1. Map farm grid. Determine which blocks need pushing vs. breaking. 2. Place Observers facing blocks to harvest. 3. Wire Observers to a central repeater loop to prevent clocking. 4. Add Repeaters to sync timing (e.g., 4 ticks for slow harvest). 5. Place Hoppers below break spots or on collection rail. 6. Route Hoppers to storage Chests. 7. Use Comparators to detect full stacks if auto-sorting needed. 8. Test with dummy items. 9. Enclose with glass/iron bars t
