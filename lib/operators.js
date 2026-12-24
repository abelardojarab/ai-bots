// Who may give the bots orders: the players in config/behaviors.json
// "humans.operators", and the Minecraft MCP's player (mayOrder). The names are
// compared exactly, as the server does: in offline mode "daddyabe79" is
// another player than "DaddyAbe79".

// the player of the Minecraft MCP, which works for the user's AI tools
const MCP_BOT = "BotBuilder";

// Returns whether the player called name is on the list of operators.
const isOperator = (behaviors, name) =>
  (behaviors.humans?.operators ?? []).includes(name);

// Returns whether the bots do what the player called name asks for in chat.
// lib/loginguard.js kicks the MCP's player unless it came from ViaProxy.
const mayOrder = (behaviors, name) =>
  name === MCP_BOT || isOperator(behaviors, name);

// Returns who wrote on a sign anyone can edit, when only the players in names
// were around, the Minecraft MCP's left out: the first who is no operator, so
// that a guest's text never counts as an operator's order, else the first
// operator, or undefined when nobody is left.
function signAuthor(behaviors, names) {
  const players = names.filter((name) => name !== MCP_BOT);
  return players.find((name) => !isOperator(behaviors, name)) ?? players[0];
}

// Returns the server commands for the player called name, who just joined:
// operator for those on the list, then their bed and game mode, if any.
function joinCommands({ humans }, name) {
  const bed = humans?.beds?.[name], mode = humans?.gamemode?.[name];
  return [
    ...(isOperator({ humans }, name) ? [`op ${name}`] : []),
    ...(bed ? [`spawnpoint ${name} ${bed.join(" ")}`] : []),
    ...(mode ? [`gamemode ${mode} ${name}`] : []),
  ];
}

module.exports = { MCP_BOT, isOperator, joinCommands, mayOrder, signAuthor };
