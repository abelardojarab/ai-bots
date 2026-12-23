// The mayor's look at the city from above: a picture of the BlueMap map from
// the minecraft-map MCP server, which the mayor's model turns into ideas for
// a more realistic city. config/behaviors.json "mapView" sets url (the MCP
// server), everyHours and views ([{ name, x, z, blocks }], taken in turn);
// without it the mayor does not look.
const path = require("path");
const { log, readJSON, writeJSON, chatLLM } = require("./core");

const FILE = path.join(__dirname, "..", "mapview.json");
const HOUR_MS = 3600000;
// a picture takes 20 to 90 s, and one waits for another
const PICTURE_MS = 240000;
const CLOSE_MS = 5000;

// Returns the result of a JSON-RPC reply, which MCP servers send as plain
// JSON or as the last event of a stream, after any notices. Throws the
// server's error, or when there is no reply in body.
function resultOf(body) {
  const messages = /^\s*\{/.test(body) ? [body]
    : [...body.matchAll(/^data:\s*(\{.*)$/gm)].map(([, data]) => data);
  const { result, error } = messages.map((text) => JSON.parse(text))
    .find((message) => message.result || message.error) ?? {};
  if (!result) throw new Error(error?.message ?? "empty reply");
  return result;
}

// Takes one picture of view ({ x, z, blocks }) from the MCP server at url;
// returns it as a data URL. Throws when there is none.
async function takePicture(url, { x, z, blocks }, request = fetch) {
  const signal = AbortSignal.timeout(PICTURE_MS);
  let session = null;
  const send = async (message) => {
    const reply = await request(url, { method: "POST",
      headers: { "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(session ? { "mcp-session-id": session } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", ...message }), signal });
    if (!reply.ok) throw new Error(`map HTTP ${reply.status}`);
    session ??= reply.headers.get("mcp-session-id");
    return reply.text();
  };
  try {
    resultOf(await send({ id: 1, method: "initialize", params: {
      protocolVersion: "2025-03-26", capabilities: {},
      clientInfo: { name: "ai-bots", version: "1" } } }));
    await send({ method: "notifications/initialized" });
    const { content, isError } = resultOf(await send({ id: 2,
      method: "tools/call", params: { name: "take_map_picture",
        arguments: { x, z, blocks } } }));
    const picture = content?.find(({ type }) => type === "image");
    if (!picture || isError) {
      throw new Error(content?.[0]?.text ?? "no picture");
    }
    return `data:${picture.mimeType};base64,${picture.data}`;
  } finally {
    // the server keeps a session until it is told to drop it, also after
    // the time ran out
    if (session) {
      await request(url, { method: "DELETE",
        signal: AbortSignal.timeout(CLOSE_MS),
        headers: { "mcp-session-id": session } }).catch(() => {});
    }
  }
}

class MapView {
  constructor(file = FILE, io = { takePicture, chatLLM }) {
    this.file = file;
    this.io = io;
    this.data = readJSON(file, { looks: 0, at: null, ideas: "" });
  }

  // Returns what the mayor's model said about the newest picture, for its
  // review; "" when there was none yet or config is missing. Looks again,
  // at the next of config.views, when the last look is everyHours old. A
  // look that fails is logged, keeps the older ideas and also waits
  // everyHours.
  async ideas(llm, config, style) {
    const { url, everyHours, views } = config ?? {};
    if (!url || !(everyHours > 0) || !views?.length) return "";
    const { at, looks } = this.data;
    if (Date.now() - Date.parse(at) < everyHours * HOUR_MS) {
      return this.data.ideas;
    }
    const view = views[looks % views.length];
    Object.assign(this.data, { at: new Date().toISOString(),
      looks: looks + 1 });
    try {
      const picture = await this.io.takePicture(url, view);
      const said = (await this.io.chatLLM(llm,
        "You are the mayor and city planner of a Minecraft town styled on "
        + `${style?.name ?? "a real city"}. You look at a picture of it `
        + "from above.",
        [{ type: "text", text: `This is ${view.name}, about ${view.blocks} `
          + `blocks from top to bottom, north up, its middle at x ${view.x} `
          + `z ${view.z}. What makes it look unlike a real city, and what `
          + "new builds would help most? Think of bare ground, streets that "
          + "lead nowhere, missing trees, squares, shops, street furniture "
          + "and roofs that all look the same. Answer with at most 4 short, "
          + "concrete ideas, each with where it goes (x and z). Add things; "
          + "do not tear down or move what stands." },
        { type: "image_url", image_url: { url: picture } }],
        { maxTokens: 1500, timeoutMs: 120000 })).trim();
      if (!said) throw new Error("the model said nothing");
      this.data.ideas = `${view.name}: ${said.slice(0, 1200)}`;
      log("mapview", `looked at ${view.name}: ${said.slice(0, 200)}`);
    } catch (error) {
      log("mapview", `could not look at ${view.name}: ${error.message}`);
    }
    writeJSON(this.file, this.data);
    return this.data.ideas;
  }
}

module.exports = { MapView, takePicture };
