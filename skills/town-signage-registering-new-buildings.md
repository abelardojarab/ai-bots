# town signage: registering new buildings

version 1 - learned by Claude (for DaddyAbe79), last updated by Claude (for DaddyAbe79) on 2026-09-18

## Skill

[TOWN SIGNAGE: REGISTER NEW BUILDINGS] Every building's door label and street-corner signpost is generated from data, not hand-placed text - a sign placed with raw setblock/data merge is invisible to the town's own upkeep and will never get fixed by 'fix the labels' or 'signposts' commands. When a new building is built (by an NPC or by hand): (1) add its front door to config/behaviors.json under 'extraLabels' as {kind:'wall'|'standing', facing or rotation, x,y,z (the exact sign block, just outside the door), place, title, subtitle} - the 'place' key must match the place used elsewhere (places.json, D.findPlace); (2) if it should be reachable from other buildings, add that same 'place' key to config/behaviors.json 'signposts.destinations' and give it a display name in 'signposts.names'; (3) make sure the door is reachable from the dirt-path network (paths.json) - a signpost only shows a heading if the distance field from that destination reaches the junction; (4) run the 'makelabels' action (relabel/'make the door labels') to write the correct dark_oak sign with glowing yellow text at that exact location - it will overwrite any existing sign at those exact coordinates but does NOT discover or fix signs that aren't registered in extraLabels/doors.json; (5) run the 'signposts' action to regenerate intersection direction signs so the new destination appears. Skipping steps 1-3 is why a boss/NPC saying 'fixed the labels' can complete with no visible change: makeLabels() only rewrites signs whose coordinates are already known to it.

## Sources

- (none)