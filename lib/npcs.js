// The AI NPCs of config/npcs.json: their names, and how to reach the model
// of each.
const { npcs: NPCS } = require("../config/npcs.json");

const NAMES = NPCS.map((npc) => npc.name);
const ASSIGNEE = new RegExp(
  `^(for )?(${NAMES.join("|")})(?=\\s|$)\\s*(to\\s+)?`, "i");

const isNpcName = (name) => NAMES.includes(name);

// "for Qwen to bake bread" -> "bake bread"
const withoutAssignee = (text) => text.replace(ASSIGNEE, "").trim();

// Returns what chatLLM needs of an NPC's llm entry: no thinkingTokens is 0,
// no authSecret is no headers. Throws an Error if thinkingTokens, which is
// added to a reply limit, is not a whole number from 0.
function llmOf({ name, llm }, secrets) {
  const { url, model, extraBody, thinkingTokens = 0, authSecret } = llm;
  if (!Number.isInteger(thinkingTokens) || thinkingTokens < 0) {
    throw new Error(`npcs.json: ${name}'s thinkingTokens is not a whole ` +
      `number from 0: ${JSON.stringify(thinkingTokens)}`);
  }
  const headers = authSecret
    ? { Authorization: `Bearer ${secrets[authSecret]}` } : {};
  return { npc: name, url, model, extraBody, thinkingTokens, headers };
}

module.exports = { NPCS, NAMES, isNpcName, withoutAssignee, llmOf };
