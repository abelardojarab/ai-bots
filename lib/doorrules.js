// How a door is set in a wall, the way a player places one from outside:
//  - facing points INTO the building, so the closed door sits flush with the outside wall and swings into the room
//    (a door facing out swings over the street and sits recessed, which looks and feels wrong);
//  - a double door's two halves hinge on their outer sides, so they swing apart; hinged the other way they swing into
//    each other and one blocks the other.
// Java door states: hinge "left" is on the left of someone looking the way the door faces.
const FACE = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
const OPPOSITE = { north: "south", south: "north", east: "west", west: "east" };

const inward = (out) => OPPOSITE[out];

// hinge for a door at (x, z) facing `facing`; partner is the other half of a double door, if any. A single door keeps
// the side it had (`keep`: the hinge cell, as {x, z} offset from the door, i.e. which side the hinge is on).
function hingeFor(facing, at, partner, keepSide) {
  const [fx, fz] = FACE[facing];
  const left = [fz, -fx || 0];   // the left of someone looking along [fx, fz]
  const side = partner ? [at.x - partner.x, at.z - partner.z] : keepSide;   // the hinge goes on this side
  if (!side) return "left";
  return side[0] * left[0] + side[1] * left[1] > 0 ? "left" : "right";
}

// which side a hinge is on, as a step from the door, for a door state
function hingeSide(facing, hinge) {
  const [fx, fz] = FACE[facing];
  const left = [fz, -fx || 0];
  return hinge === "left" ? left : [-left[0] || 0, -left[1] || 0];
}

function withState(state, props) {
  return String(state).replace(/\[([^\]]*)\]/, (_, inner) => {
    const kv = Object.fromEntries(inner.split(",").filter(Boolean).map((s) => s.split("=")));
    Object.assign(kv, props);
    return `[${Object.entries(kv).map(([k, v]) => `${k}=${v}`).join(",")}]`;
  });
}

module.exports = { FACE, OPPOSITE, inward, hingeFor, hingeSide, withState };
