const test = require("node:test");
const assert = require("node:assert/strict");
const { AmbientEngine, ZONES } = require("../lib/ambient");

test("AmbientEngine - accurately detects player entry into designated zones", () => {
  const engine = new AmbientEngine(null);

  // 1. Titanic Zone
  const onTitanic = { x: 75, y: 68, z: 20 };
  assert.equal(engine.zoneAt(onTitanic), "titanic");

  // 2. Science Tower Zone
  const inTower = { x: 35, y: 110, z: 28 };
  assert.equal(engine.zoneAt(inTower), "science_tower");

  // 3. Stadium Zone
  const onPitch = { x: 0, y: 69, z: 161 };
  assert.equal(engine.zoneAt(onPitch), "stadium");

  // 4. Central Plaza Zone
  const inPlaza = { x: 12, y: 69, z: 25 };
  assert.equal(engine.zoneAt(inPlaza), "plaza");

  // 5. Aiden's House (Woodland Mansion)
  const inMansion = { x: -100, y: 75, z: 150 };
  assert.equal(engine.zoneAt(inMansion), "aiden_house");

  // 6. Wilderness / Outside any zone
  const inWilderness = { x: 500, y: 64, z: 500 };
  assert.equal(engine.zoneAt(inWilderness), null);
});

test("AmbientEngine - zone definitions contain valid sound events", () => {
  for (const [key, zone] of Object.entries(ZONES)) {
    assert.ok(zone.name, `${key} must have a display name`);
    assert.ok(Array.isArray(zone.enterSounds) && zone.enterSounds.length > 0, `${key} must have enter sounds`);
    for (const s of zone.enterSounds) {
      assert.ok(s.sound.startsWith("minecraft:"), `sound ${s.sound} should have namespace`);
      assert.ok(s.pitch > 0 && s.pitch <= 2.0);
    }
  }
});
