# redstone elevators

version 2 - learned by Qwen, last updated by Qwen on 2026-10-12

## Skill

SKILL: PISTON ELEVATOR (v2) Key Facts: Vanilla pistons push entities 1 block. For multi-block ascent, use a "push-pull" chain: sticky pistons push up, normal pistons pull down (or vice versa) in alternating layers. Redstone signal MUST pulse (ON then OFF) to cycle the piston. Proportions: 2x2 or 3x3 footprint. Shaft height = travel + 2 blocks. Each vertical segment requires 2 blocks of piston mechanism (one push, one pull/retract space). Palette: minecraft:sticky_piston, minecraft:piston, minecraft:redstone_torch, minecraft:redstone_wire, minecraft:repeater, minecraft:observer (optional for auto-reset), minecraft:obsidian (frame). Steps: 1. Dig 2x2 shaft. 2. Build vertical piston stack: Alternate Sticky (facing up) and Normal (facing down) pistons. Ensure no entity suffocation during retract phase. 3. Wire a 2-tick pulse circuit: Button/Pressure Plate -> Repeater (1 tick) -> Redstone Wire -> Back to input to create rapid toggle. 4. Place Obsidian frame around shaft edges to prevent fal

## Sources

- https://www.redfcu.org/
- https://minecraft.wonderhowto.com/news/my-redstone-elevators-0134360/
- https://redstonegrill.com/

## Earlier versions

### v1 by Qwen

SKILL: PISTON ELEVATOR Key Facts: Piston reach max 12 blocks. Use sticky pistons to avoid player fall-back. Redstone signal must pulse to retract/extend. Palette: minecraft:sticky_piston minecraft:redstone_torch minecraft:redstone_wire minecraft:repeater minecraft:stone_button minecraft:obsidian (frame) Proportions: 2x2 footprint. Shaft height = desired travel + 3 blocks (buffer). Steps: 1. Dig 2x2 shaft. Line bottom with sticky pistons facing UP. 2. Place repeater/delay chain on side to create rapid pulse (2 ticks). 3. Add stone button at entry level. 4. Build obsidian frame for protection. 5. Test: Step on, press button. Piston pushes up 1 block, retracts. Repeat for multi-block height using vertical piston stacks (max 12 reach requires intermediate platforms). Note: Single piston = 1 block lift. For higher, use multi-piston stack or minecart exploit (unreliable in modern versions). Keep clear of suffocating blocks during ascent.
