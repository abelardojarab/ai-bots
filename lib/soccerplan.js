// Soccer: who plays on which side, where the NPCs run, and how they get to
// the pitch.
const { log, sleep } = require("./core");

// the ball in one of these rows between the posts is a goal
const GOAL_Z = { south: 144, north: 178 };
const WALK_MS = 30000;      // as long as a player waits for an NPC to walk

// Returns the teams of a soccer game, { north, south }, as { name, human }
// or { name, ai }: the human, if any, plays for the north, and the NPCs
// fill both sides in turn, so that they differ by one player at most.
function lineUp(human, npcs) {
  const north = human ? [{ name: human, human: true }] : [], south = [];
  for (const ai of npcs) {
    (south.length < north.length ? south : north).push({ name: ai.name, ai });
  }
  return { north, south };
}

// Returns where each NPC of a side runs, as Map player -> { x, z }: the one
// nearest the ball gets behind it, facing the goal at goalZ; the other
// stands between the ball and their own goal. where has the players'
// positions by name; one without a position is left out.
function positions(side, ball, goalZ, where) {
  const toGoal = goalZ === GOAL_Z.north ? 1 : -1;
  const own = goalZ === GOAL_Z.north ? GOAL_Z.south : GOAL_Z.north;
  const away = ({ name }) =>
    Math.hypot(where[name].x - ball.x, where[name].z - ball.z);
  const runners = side.filter(({ ai, name }) => ai && where[name])
    .sort((one, two) => away(one) - away(two));
  return new Map(runners.map((player, index) => [player, index === 0
    ? { x: ball.x + 0.5, z: ball.z + 0.5 - toGoal * 1.2 }
    : { x: ball.x / 2, z: (ball.z + own) / 2 }]));
}

// Returns the way { vx, vz } an NPC kicks the ball: toward the goal at goalZ,
// or slantwise past a player who stands right there. players has their
// positions; without a free way it is the straight one.
function kick(ball, goalZ, players) {
  const goalX = (Math.random() - 0.5) * 3 - ball.x - 0.5;
  const distance = Math.hypot(goalX, goalZ - ball.z);
  const step = (way) =>
    (Math.abs(way / distance) > 0.38 ? Math.sign(way) : 0);
  const straight = { vx: step(goalX), vz: step(goalZ - ball.z) };
  const middle = ball.x > 0 ? -1 : 1, vz = Math.sign(goalZ - ball.z);
  const free = ({ vx, vz: ahead }) => !players.some(({ x, z }) =>
    Math.floor(x) === ball.x + vx && Math.floor(z) === ball.z + ahead);
  return [straight, { vx: middle, vz }, { vx: -middle, vz }].find(free)
    ?? straight;
}

// Brings an NPC to its place on the pitch: on foot, as the train takes over
// a minute. One that is not there after walkMs hops. One that fails, say as
// it lost its connection, is left where it is: the others play.
async function toPitch(ai, spot, walkMs = WALK_MS) {
  let there = false;
  const walk = ai.walkRouteInner(spot, { label: "the stadium",
    noPaths: true }).then(() => { there = true; }).catch(() => {});
  await Promise.race([walk, sleep(walkMs)]);
  if (there) return;
  try {
    ai.cancel = true;
    ai.bot.pathfinder.setGoal(null);
    await walk;
    ai.cancel = false;
    await ai.standOn(spot);
  } catch (error) {
    log(ai.name, "did not get to the pitch:", error.message);
  } finally {
    ai.cancel = false;
  }
}

module.exports = { GOAL_Z, lineUp, positions, kick, toPitch };
