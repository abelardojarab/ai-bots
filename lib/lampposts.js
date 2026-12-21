// The town's outdoor light is a night lamp post: two fences, a redstone
// lamp and an inverted daylight detector on top. The detector powers the
// lamp when the light drops, so it is on at night and off by day.
// A post never stands on a road or path cell: it goes beside it.

const POST = [
  "minecraft:dark_oak_fence",
  "minecraft:dark_oak_fence",
  "minecraft:redstone_lamp",
  "minecraft:daylight_detector[inverted=true]",
];
// posts stand at least this far apart (blocks, in a straight line)
const SPACING = 12;
// how far up or down (blocks) another post counts for the spacing: one
// on ground up to 4 blocks higher or lower than this one
const SLOPE = 4;
// natural ground a post may stand on beside a road
const VERGE = /^(grass_block|dirt|moss_block|podzol)$/;
// road and plaza paving: a post on it is a post in the road
const PAVING = new RegExp("^(dirt_path|gravel|polished_andesite|andesite"
  + "|stone_bricks|.*_stone_bricks|smooth_stone|.*cobblestone|.*_slab"
  + "|.*_stairs|.*_concrete|.*_terracotta|bricks)$");
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

// Returns true when the cells of a post at x z, from y + from up to
// y + POST.length - 1, are all air (false when one is not loaded).
function free(x, y, z, from, nameAt) {
  for (let height = from; height < POST.length; height++) {
    if (nameAt(x, y + height, z) !== "air") return false;
  }
  return true;
}

// Returns where the post for a light goes, or null for no post. The
// light stands at x y z, on the ground block at y - 1. Unknown ground
// (not loaded): null. Ground that is neither a mapped path nor paving:
// the light's own cell when the three blocks over it are air, else
// null (it is not moved). A mapped path or paving: the first side cell
// with verge ground, no mapped path and air for the whole post, else
// null. isRoad(x, z): a mapped path cell; nameAt(x, y, z): the block
// name there, undefined when not loaded.
function postSpot(light, isRoad, nameAt) {
  const { x, y, z } = light;
  const own = nameAt(x, y - 1, z);
  if (!own) return null;
  if (!isRoad(x, z) && !PAVING.test(own)) {
    return free(x, y, z, 1, nameAt) ? { x, z } : null;
  }
  for (const [dx, dz] of SIDES) {
    const side = { x: x + dx, z: z + dz };
    if (isRoad(side.x, side.z)) continue;
    const ground = nameAt(side.x, y - 1, side.z) ?? "";
    if (VERGE.test(ground) && free(side.x, y, side.z, 0, nameAt)) return side;
  }
  return null;
}

// Returns true when a post at spot, on ground at y - 1, is at least
// SPACING from every post in others ({x, y, z}, built this run) that
// stands within SLOPE blocks higher or lower, as clearOfPosts counts.
// slack shortens SPACING by that many blocks, for a spot that may yet
// move that far.
function farEnough(spot, y, others, slack = 0) {
  return others.every((other) => Math.abs(other.y - y) > SLOPE
    || Math.hypot(other.x - spot.x, other.z - spot.z) >= SPACING - slack);
}

// what a lantern on a post stands on (lib/perception.js uses the same)
const POST_PIECE = /fence|wall|post|chain/;

// Returns true when no lamp post stands closer than SPACING to a post at
// spot, on ground at y - 1: no night lamp (a redstone lamp under a daylight
// detector) and no lantern post (a lantern or soul lantern on two post
// pieces; one on a single fence is a railing light, as raised walkways have,
// not a post), in that circle from SLOPE blocks under the new lamp (y + 2)
// to SLOPE blocks over it. Returns false when a cell it needs is not loaded,
// as a post there cannot be ruled out.
function clearOfPosts(spot, y, nameAt) {
  const lampY = y + 2;
  for (let dx = 1 - SPACING; dx < SPACING; dx++) {
    for (let dz = 1 - SPACING; dz < SPACING; dz++) {
      if (Math.hypot(dx, dz) >= SPACING) continue;
      const x = spot.x + dx, z = spot.z + dz;
      for (let height = -SLOPE; height <= SLOPE; height++) {
        const cellY = lampY + height;
        const block = nameAt(x, cellY, z);
        if (block === undefined) return false;
        if (block === "redstone_lamp") {
          const sensor = nameAt(x, cellY + 1, z);
          if (sensor === undefined || sensor === "daylight_detector") {
            return false;
          }
          continue;
        }
        if (!/^(soul_)?lantern$/.test(block)) continue;
        const under = [1, 2].map((down) => nameAt(x, cellY - down, z));
        if (under.includes(undefined)) return false;
        if (under.every((name) => POST_PIECE.test(name))) return false;
      }
    }
  }
  return true;
}

module.exports = {
  POST, POST_PIECE, postSpot, farEnough, clearOfPosts,
};
