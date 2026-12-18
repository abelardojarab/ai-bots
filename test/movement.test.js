const test = require("node:test");
const assert = require("node:assert/strict");
const { movementMethods } = require("../lib/npc/movement");

test("doorBetween - detects when a doorway separates NPC from destination", () => {
  // A door facing north at (86, 68, 25).
  // Axis is z (north/south).
  const door = { x: 86, y: 68, z: 25, facing: "north" };

  // NPC is outside at z=28, target is inside at z=20. Door is at z=25.
  const meOutside = { x: 86.5, y: 68, z: 28 };
  const targetInside = { x: 86, y: 68, z: 20 };

  const between = movementMethods.doorBetween(door, meOutside, targetInside);
  assert.equal(between, true, "door should be between outside NPC and inside target");

  // NPC is outside at z=28, target is also outside at z=32.
  const targetOutside = { x: 86, y: 68, z: 32 };
  const notBetween = movementMethods.doorBetween(door, meOutside, targetOutside);
  assert.equal(notBetween, false, "door should NOT be between when both are on the same side");

  // NPC is inside at z=20, target is outside at z=28.
  const meInside = { x: 86.5, y: 68, z: 20 };
  const betweenReverse = movementMethods.doorBetween(door, meInside, targetOutside);
  assert.equal(betweenReverse, true, "door should be between inside NPC and outside target");

  // Door is too far away (distance > 8)
  const farAway = { x: 86.5, y: 68, z: 50 };
  assert.equal(movementMethods.doorBetween(door, farAway, targetInside), false, "distant door should be ignored");
});

test("doorBetween - a door beside the way is not passed", () => {
  // The hut door by Qwen's house faces east at (-33, 69, 33); walking along z 37 crosses the hut's wall, not its door.
  const door = { x: -33, y: 69, z: 33, facing: "east" };
  assert.equal(movementMethods.doorBetween(door, { x: -39.5, y: 69, z: 37.5 }, { x: -29, y: 69, z: 37 }), false);
  assert.equal(movementMethods.doorBetween(door, { x: -36.5, y: 69, z: 33.5 }, { x: -31, y: 69, z: 34 }), true);
});

test("behindOf - calculates position directly behind entity", () => {
  // yaw 0 = facing south (positive Z in Minecraft coordinates)
  // Behind should be in the opposite direction (negative Z)
  const entity = { x: 10, y: 64, z: 10, yaw: 0 };
  const behind = movementMethods.behindOf(entity);

  assert.ok(behind.x >= 9 && behind.x <= 11);
  assert.ok(behind.z < 10, `behind Z should be less than 10, got ${behind.z}`);
  assert.equal(behind.y, 64);
});
