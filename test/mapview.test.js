const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { MapView, takePicture } = require("../lib/mapview");

const VIEWS = [{ name: "the port", x: 60, z: 30, blocks: 130 },
  { name: "the farm", x: 0, z: 9, blocks: 99 }];
const CONFIG = { url: "http://map/mcp", everyHours: 6, views: VIEWS };

// A MapView with a file of its own; answer is the model's reply, or null
// when taking the picture fails.
function mapView(answer) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "map-")),
    "mapview.json");
  const seen = [];
  const state = { answer };
  const io = { takePicture: async (_, view) => {
    seen.push(view.name);
    if (state.answer === null) throw new Error("map is down");
    return "data:image/jpeg;base64,AAAA";
  }, chatLLM: async (_, system, user) => {
    state.system = system;
    seen.push(user[1].image_url.url);
    return state.answer;
  } };
  const view = new MapView(file, io);
  const old = () => { view.data.at = new Date(Date.now() - 7 * 3600000)
    .toISOString(); };
  return { view, seen, state, old, file };
}

test("the mayor looks once per everyHours, at the next view each time",
  async () => {
    const { view, seen, old, file } = mapView("plant trees at 1 2");
    assert.equal(await view.ideas({}, CONFIG), "the port: plant trees at 1 2");
    assert.equal(await view.ideas({}, CONFIG), "the port: plant trees at 1 2");
    assert.deepEqual(seen, ["the port", "data:image/jpeg;base64,AAAA"]);
    old();
    assert.match(await view.ideas({}, CONFIG), /^the farm: /);
    old();
    assert.match(await view.ideas({}, CONFIG), /^the port: /);
    assert.equal(JSON.parse(fs.readFileSync(file)).looks, 3);
  });

test("a look that fails or says nothing keeps the older ideas and is not "
  + "retried at once", async () => {
  for (const answer of [null, "  "]) {
    const { view, seen, state, old } = mapView("add a square");
    await view.ideas({}, CONFIG);
    state.answer = answer;
    old();
    assert.equal(await view.ideas({}, CONFIG), "the port: add a square");
    const looks = seen.length;
    await view.ideas({}, CONFIG);
    assert.equal(seen.length, looks);
  }
});

test("the mayor is told the town's style, and long ideas are cut", async () => {
  const { view, state } = mapView("x".repeat(2000));
  const ideas = await view.ideas({}, CONFIG, { name: "London" });
  assert.equal(ideas, `the port: ${"x".repeat(1200)}`);
  assert.match(state.system, /styled on London\./);
  const plain = mapView("x");
  await plain.view.ideas({}, CONFIG);
  assert.match(plain.state.system, /styled on a real city\./);
});

test("without a full config the mayor does not look", async () => {
  for (const config of [undefined, { ...CONFIG, url: "" },
    { ...CONFIG, everyHours: 0 }, { ...CONFIG, everyHours: -1 },
    { ...CONFIG, views: [] }, { ...CONFIG, views: undefined }]) {
    const { view, seen } = mapView("x");
    assert.equal(await view.ideas({}, config), "");
    assert.deepEqual(seen, []);
  }
});

// A map server that answers the tool call with result, as a stream event
// or as plain JSON.
function server(result, { stream = true, ok = true,
  start = { result: { capabilities: {} } } } = {}) {
  const calls = [];
  const request = async (_, { method: verb, headers, body }) => {
    if (verb === "DELETE") {
      calls.push([verb, headers["mcp-session-id"]]);
      throw new Error("not allowed");
    }
    const { method, params, id } = JSON.parse(body);
    calls.push([method, headers["mcp-session-id"], params?.arguments]);
    const answer = id === 1 ? start : result;
    const reply = JSON.stringify({ jsonrpc: "2.0", id, ...answer });
    const notice = JSON.stringify({ method: "notifications/progress" });
    return { ok, status: 503,
      headers: { get: () => (id === 1 ? "s1" : null) },
      text: async () => (stream ? `data:\n\nevent: message\ndata: ${notice}\n\n`
        + `event: message\ndata: ${reply}\n\n` : reply) };
  };
  return { calls, take: () => takePicture("http://map/mcp", VIEWS[0],
    request) };
}
const PICTURE = { result: { content: [{ type: "text", text: "Saved" },
  { type: "image", mimeType: "image/jpeg", data: "QUJD" }] } };

test("a picture is taken in one session, which is then closed, from a "
  + "stream or plain reply",
  async () => {
    for (const stream of [true, false]) {
      const { calls, take } = server(PICTURE, { stream });
      assert.equal(await take(), "data:image/jpeg;base64,QUJD");
      assert.deepEqual(calls.map(([method, session]) => [method, session]),
        [["initialize", undefined], ["notifications/initialized", "s1"],
          ["tools/call", "s1"], ["DELETE", "s1"]]);
      assert.deepEqual(calls[2][2], { x: 60, z: 30, blocks: 130 });
    }
  });

test("no picture, an error and a refused request are thrown", async () => {
  await assert.rejects(server({ result: { content: [
    { type: "text", text: "BlueMap is down" }] } }).take(), /BlueMap is down/);
  await assert.rejects(server({ error: { message: "bad" } }).take(), /bad/);
  await assert.rejects(server({}).take(), /empty reply/);
  await assert.rejects(server(PICTURE, { start: { error: {
    message: "too old" } } }).take(), /too old/);
  for (const result of [{}, { content: [] }]) {
    await assert.rejects(server({ result }).take(), /no picture/);
  }
  await assert.rejects(server({ result: { ...PICTURE.result,
    isError: true } }).take(), /Saved/);
  await assert.rejects(server(PICTURE, { ok: false }).take(), /HTTP 503/);
});

test("the session is closed after an error too, if one was opened",
  async () => {
    const failed = server({ error: { message: "bad" } });
    await assert.rejects(failed.take(), /bad/);
    assert.deepEqual(failed.calls.at(-1), ["DELETE", "s1"]);
    const refused = server(PICTURE, { ok: false });
    await assert.rejects(refused.take(), /HTTP 503/);
    assert.equal(refused.calls.length, 1);
  });
