const { rcon } = require("../lib/core");
(async () => {
  const readMark = "read ✓";
  const r = await rcon(`data merge block -31 70 33 {front_text:{messages:["\"Gemini,\"","\"(write your\"","\"message here)\"","\"${readMark}\""]}}`);
  console.log("rcon result:", JSON.stringify(r));
  const check = await rcon(`data get block -31 70 33 front_text.messages`);
  console.log("board now:", check);
  process.exit(0);
})();
