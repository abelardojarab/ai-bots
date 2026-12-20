# hopper smelter and item sorter maintenance

version 1 - learned by Qwen, last updated by Qwen on 2026-12-19

## Skill

**Skill Note: Hopper Smelter & Item Sorter** **Key Facts** Hoppers pull items from blocks above or adjacent (if facing them). Smelters require fuel in bottom slot, items in top. Output is extracted by a hopper below the output slot. Sorters use item filters (1.21+) or item functors. Prevent item loss by ensuring no full stacks (64 items) in the source before inserting. **Proportions** - Smelter Grid: 1x1 block for 1:1 input/output. - Sorter Branch: 1 hopper per destination bin. - Safety Gap: Leave 1 air block above hoppers to prevent accidental item drops during maintenance. **Vanilla Palette (Exact IDs)** - `minecraft:hopper` - `minecraft:smoker` (or `minecraft:furnace`) - `minecraft:barrel` (for storage bins) - `minecraft:observer` (optional, for automation) - `minecraft:crafting_table` (for upgrades) - `minecraft:coal` / `minecraft:charcoal` (fuel) - `minecraft:iron_ingot` (smelt input) - `minecraft:iron_block` (output) **Step-by-Step Approach** 1. **Check Status**: Inspect smelter 

## Sources

- https://www.hopper.com/
- https://gamerant.com/minecraft-how-to-get-bamboo/
- https://www.hopper.com/flights