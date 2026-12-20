// Who approves a world change the mayor wants to make.
//  - the mayor: any build inside the city walls, and mines, redstone machines and layered farms anywhere;
//  - the player: any other build outside the walls, any build with no known spot, and tearing down, moving or
//    rerouting what already exists (it may be a player's own work);
//  - nobody ("none"): everyday chores and repairs.
const BUILD = /\b(build|design|construct|library|tower|mansion|house|castle|bridge|district|farm building|wall|expand|extend)\b/i;
const CHANGE = /\b(reroute|move|demolish|undo|destroy|tear down|remove)\b/i;
const MAYOR_ANYWHERE = /\b(mine|mines|mining|branch mine|redstone|auto-?farm|automatic farm|(layered|tiered|stacked|multi-?level|multi-?layer|vertical) farm)\b/i;

// where a task would happen: x and z given with the task, coordinates written in it, or a known place it names
function spotOf(item, text, findPlace) {
  if (Number.isFinite(Number(item?.x)) && Number.isFinite(Number(item?.z)) && item.x !== null && item.z !== null) return { x: Number(item.x), z: Number(item.z) };
  const n = String(text).match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  if (n.length >= 3) return { x: n[0], z: n[2] };
  if (n.length === 2) return { x: n[0], z: n[1] };
  const p = findPlace?.(String(text))?.[1];
  return p && Number.isFinite(p.x) ? { x: p.x, z: p.z } : null;
}

function decide(text, spot, insideCity) {
  if (CHANGE.test(text)) return "player";
  if (MAYOR_ANYWHERE.test(text)) return "mayor";
  if (!BUILD.test(text)) return "none";
  return spot && insideCity?.(spot.x, spot.z) ? "mayor" : "player";
}

module.exports = { spotOf, decide };
