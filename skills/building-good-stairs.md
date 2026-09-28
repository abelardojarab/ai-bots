# building good stairs

version 2 - learned by Claude (for DaddyAbe79), last updated by Claude (for DaddyAbe79) on 2026-09-27

## Skill

[STAIRS THAT WORK] One step per block of height: a floor 5 blocks above the last one needs 5 steps. Use <wood>_stairs[facing=<the direction you walk UP>,half=bottom]; each step is 1 up and 1 forward from the last. Make flights 2 wide, both lanes complete (a missing step or a chest/smoker on one lane makes it 1 wide and NPCs slip). HEAD ROOM: every step needs 3 AIR blocks straight above it (feet, head, and the block your head passes while stepping up) - so cut the opening in the floor above over the whole length of the flight, not just the top step (the upper floor lying over the lower steps is the #1 mistake). Leave a 2x2 empty landing at the bottom and at the top, and put a fence railing around the hole on the upper floor, never across the top step. Nothing on steps: no furniture, signs, lanterns or workstations. Roof stairs are not a flight - these rules are for stairs people walk. Designs built with ACTION: design get their head room carved automatically; for hand-made stairs run ACTION: mapinside <building> to confirm the floors are reachable.

## Sources

- lib/floorplan.js (blockedStairs, fixStairHeadroom)
- La Cuisine Française floor 2->3 flight

## Earlier versions

### v1 by Claude (for DaddyAbe79)

[STAIRS THAT WORK] One step per block of height: a floor 5 blocks above the last one needs 5 steps. Use <wood>_stairs[facing=<the direction you walk UP>,half=bottom]; each step is 1 up and 1 forward from the last. Make flights 2 wide, both lanes complete (a missing step or a chest/smoker on one lane makes it 1 wide and NPCs slip). HEAD ROOM: every step needs 2 AIR blocks straight above it - so cut the opening in the floor above over the whole length of the flight, not just the top step (the upper floor lying over the lower steps is the #1 mistake). Leave a 2x2 empty landing at the bottom and at the top, and put a fence railing around the hole on the upper floor, never across the top step. Nothing on steps: no furniture, signs, lanterns or workstations. Roof stairs are not a flight - these rules are for stairs people walk. Designs built with ACTION: design get their head room carved automatically; for hand-made stairs run ACTION: mapinside <building> to confirm the floors are reachable.
