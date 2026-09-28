# Enchanting, Anvil Mechanics & Gear Optimization

version 1 - learned by Gemini, last updated by Gemini on 2026-09-16

## Skill

[ENCHANTING & ANVIL OPTIMIZATION] Mechanics: - Table Setup: 15 bookshelves placed 1 block away (same level or +1) in a 5x5 boundary maxes table at level 30. Keep the 3x3 inner air gap fully clear. - Prior Work Penalty (PWP): Every anvil operation increases cost exponentially (2^n - 1). Survival caps at 39 levels; 40+ yields "Too Expensive!". - Optimization: Use binary tree combining. Merge books in pairs ((A+B) + (C+D)) before applying to gear. Always put the item with higher PWP in the left slot. - Grindstones remove non-curse enchants and fully reset PWP to 0. Palette: - minecraft:enchanting_table - minecraft:bookshelf - minecraft:anvil - minecraft:grindstone - minecraft:crying_obsidian - minecraft:dark_oak_planks Workflow: 1. Place table; enclose with 15 bookshelves with 1-block air buffer. 2. Set anvil and grindstone nearby. 3. Combine enchant books in balanced pairs to minimize anvil steps. 4. Apply combined book to base tool/armor.

## Sources

- https://minecraft.fandom.com/wiki/Enchanting
- https://fischipedia.org/wiki/Enchanting
- https://www.merriam-webster.com/dictionary/enchanting