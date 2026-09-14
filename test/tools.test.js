const test = require("node:test");
const assert = require("node:assert/strict");
const { Tools } = require("../lib/tools");

test("Tools.read - enforces path sandboxing", () => {
  const tools = new Tools(["secret-rcon-token-123"]);

  // Attempting directory traversal outside the ai-bots folder
  const escaped = tools.read("tester", "../../etc/passwd");
  assert.match(escaped, /only files inside ~/);

  // Valid local file
  const readme = tools.read("tester", "README.md");
  assert.ok(readme.length > 50, "should read local README.md");
});

test("Tools.write - enforces directory containment and JSON validation", () => {
  const tools = new Tools();

  // Attempting write outside config/ and skills/
  const rejected = tools.write("tester", "bots.js", "malicious payload");
  assert.match(rejected, /rules can only be written inside config\/ and skills\//);

  // Attempting write of malformed JSON
  const invalidJson = tools.write("tester", "config/test_invalid.json", "{ not: valid json");
  assert.match(invalidJson, /invalid JSON/);
});

test("Tools.redact - strips sensitive credential values", () => {
  const secrets = ["rcon-super-password-xyz", "litellm-token-secret-abc"];
  const tools = new Tools(secrets);

  const textWithSecrets = "Connected with rcon-super-password-xyz to host using litellm-token-secret-abc successfully.";
  const redacted = tools.redact(textWithSecrets);

  assert.doesNotMatch(redacted, /rcon-super-password-xyz/);
  assert.doesNotMatch(redacted, /litellm-token-secret-abc/);
  assert.ok(redacted.includes("[redacted]"));
});
