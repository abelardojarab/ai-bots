const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
// lib/core.js needs the live secrets
require.cache[require.resolve("../lib/core")] = { loaded: true, exports: {
  readJSON: (file, fallback) => (fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback),
  writeJSON: (file, data) => fs.writeFileSync(file, JSON.stringify(data)) } };
const { Agenda } = require("../lib/agenda");

const slot = (from, to, what) => ({ from, to, label: what, do: what });
const NIGHT = slot(12500, 24000, "sleep");

test("the mayor's plan goes over the settings, and is kept", (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "agenda-"));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const file = path.join(folder, "agenda.json");
  const behaviors = { agenda: { default: [slot(0, 9000, "visit"), NIGHT],
    Qwen: [slot(0, 9000, "craft"), NIGHT] } };
  const before = structuredClone(behaviors);
  const agenda = new Agenda(behaviors, file);
  assert.deepEqual(agenda.of("Qwen"), before.agenda.Qwen);
  assert.deepEqual(agenda.of("Mistral"), before.agenda.default);

  const day = slot(0, 12500, "rounds");
  agenda.plan("Qwen", [day, slot(12000, 12501, "craft")]);
  agenda.plan("Mistral", [day]);
  for (const each of [agenda, new Agenda(behaviors, file)]) {
    assert.deepEqual(each.of("Qwen"), [day, NIGHT]);
    assert.deepEqual(each.of("Mistral"), [day, NIGHT]);
    assert.deepEqual(each.of("Glimmer"), before.agenda.default);
  }
  assert.deepEqual(behaviors, before);
  // the settings are read again when they change
  const late = slot(13000, 24000, "sleep");
  behaviors.agenda = { default: [late] };
  assert.deepEqual(agenda.of("Qwen"), [day, late]);
});
