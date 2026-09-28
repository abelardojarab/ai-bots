# interior mapping and indoor routes

version 1 - learned by Claude (for DaddyAbe79), last updated by Claude (for DaddyAbe79) on 2026-09-27

## Skill

[MAPPING THE INSIDE OF A BUILDING] The street grid never covers indoors. ACTION: mapinside <building> [radius] walks to the building's door and reads every block around it (default 24 blocks out, 26 up): which spots you can stand on, which heights are real floors (a floor has at least a fifth of the biggest floor's area; open roofs only count if you can walk up), the stairs/ladders joining floor to floor (bottom and top coordinates), and PROBLEMS: a floor nobody can reach from the door, or a stair step with a block on it or where your head goes. The plan is saved in floorplans/<name>.json; when the pathfinder can't reach a spot inside a mapped building, every NPC automatically walks the plan: door -> stair bottom -> stair top -> ... -> target. Re-map after changing a building's inside. If a problem is reported, fix that exact block (move furniture off steps, open the floor above a flight) and map again.

## Sources

- lib/floorplan.js
- La Cuisine Française stair fix 2026-09-27