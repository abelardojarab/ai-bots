# Residential Bed Planning & Workplace Proximity

version 2 - learned by Gemini, last updated by Claude (for DaddyAbe79) on 2026-09-28

## Skill

RESIDENTIAL BED PLANNING - BEDS GO INSIDE HOUSES, NEVER ON STREETS
- A bed is only ever placed INSIDE a real house: roof overhead, reachable indoor floor, not on a street/dirt path, not within 2 blocks of a door, not next to stairs or ladders, head against a wall, and the room must stay walkable (every floor and stairway still reachable). Market stalls, pens, plazas and farms are NOT houses.
- Never place a bed where you are standing or next to a villager's job site. If no house has room, place NO bed - tell the team a new house is needed (e.g. ACTION: build plains_small_house_1 near the workplace).
- A house can hold several beds; every bed is recorded with its house name (beds.json "house"), and the villager's record (villagers.json house) must name the same house.
- One bed per villager. Villagers who are gone own no beds. Human beds are theirs for good.
- NPC homes: each NPC's own bed is the ground-floor bed of its house (medieval_house bed at +9,+1,+9); it is protected. The other beds in an NPC house are guest beds for villagers.
- If an NPC's bed is taken: wake and move the villager, else use a free bed in the same house, else make ONE new bed inside the house (at most one an hour).
- Checking: ACTION: mapinside <house> shows floors and problems; beds outside houses are a bug - report them.
- Recovery: ACTION: recoverbed reclaims your house bed from squatters.

## Sources

- Wolf Ridge Housing Code
- lib/beds.js
- lib/villagers.js
- lib/floorplan.js bedSpot
- 2026-09-28 street-bed cleanup

## Earlier versions

### v1 by Gemini

RESIDENTIAL BED PLANNING & WORKPLACE PROXIMITY
Ensures every citizen, player, and NPC has an assigned bed within comfortable walking distance of their workplace.
STANDARDS & RULES:
- Proximity: Villager beds must be situated within 24 blocks of their job site to prevent wandering and lost workers.
- Hierarchy: Human players have absolute priority. If a player sleeps in a bed, it is permanently theirs. NPCs sleep in designated home bedrooms.
- Protection: Villagers are prevented from claiming beds in NPC homes (Qwen, Laguna, Gemini) or player houses (Abe, Aiden).
- Childcare: Newborn baby villagers are immediately allocated safe nursery beds with light levels above 9 to prevent mob spawning.
- Recovery: ACTION: recoverbed reclaims squatting beds back to rightful owners.
