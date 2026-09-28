# wayfinding without a path

version 1 - learned by setup engineer, last updated by setup engineer on 2026-09-17

## Skill

How to reach a place when the roads and the pathfinder give up. 1) Prefer the city paths (route grid) and the via points of areas.json. 2) When stuck, stop and look around 10 blocks: stairs, ladders, slabs, gates, doors, water. 3) If the target is higher or lower, walk to the base of the stairs or ladder that is nearest to the target and climb it, then try again. 4) Otherwise use stepping stones: nearby standable spots that are closer to the target and that the pathfinder can reach; hop stone by stone. 5) Water is fine: swim across and jump out at a 1-block edge. 6) In creative, a scaffold tower is the last resort, never the first. 7) Remember the stones that worked for that destination (routes_learned.json) and reuse them; if nothing works, record a lesson and tell the player instead of teleporting. Examples: the stadium stands are reached by climbing the stair rows from the pitch edge (x=-27 up to x=-30 at z=155); the hot tub is entered by stepping over its 1-block quartz rim from the south steps at 0 69 139.

## Sources

- (none)