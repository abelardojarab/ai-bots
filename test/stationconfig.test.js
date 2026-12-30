const test = require("node:test");
const assert = require("node:assert/strict");

const behaviors = require("../config/behaviors.json");
const areas = require("../config/areas.json");

// Production-config guard: every station cart must have an area with an
// entrance and a platform, or travel to it has no ground point. It says
// nothing about the cart's stop, button, chest or dispenser; the ride
// itself is covered by test/carts.test.js. At head every cart has both.
test("every stationCarts entry has an area with entrance and platform", () => {
  assert.ok(behaviors.stationCarts.length > 0);
  const broken = [];
  for (const station of behaviors.stationCarts) {
    const spot = areas[station.name];
    if (!spot) {
      broken.push(`${station.name}: no entry in config/areas.json; ` +
        "add one with entrance and platform so bots can travel there");
      continue;
    }
    if (!spot.areas?.entrance) {
      broken.push(`${station.name}: no entrance in config/areas.json; ` +
        "add one so bots can travel there");
    }
    if (!spot.areas?.platform) {
      broken.push(`${station.name}: no platform in config/areas.json; ` +
        "add one so bots can travel there");
    }
  }
  assert.deepEqual(broken, []);
});
