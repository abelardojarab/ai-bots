// The "ai" ops command with stub servers.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Ops } = require("../lib/ops");

// Returns the answer to "ai" when the two servers send these replies.
async function load(context, ...replies) {
  const ops = new Ops({});
  context.mock.method(ops, "audit", () => {});
  context.mock.method(globalThis, "fetch", async () => replies.shift());
  return ops.run("Gemini", "ai");
}

test("ai shows a server's load, and ? for what is no number or missing",
  async (context) => {
    const line = (key, value) =>
      `vllm:${key}{engine="0",model_name="m"} ${value}\n`;
    assert.equal(await load(context, new Response(
      line("num_requests_running", "1.0") + line("num_requests_waiting", "+Inf")
      + line("kv_cache_usage_perc", "2.834E-01")),
    new Response(line("num_requests_waiting", "0.0"))),
    "Qwen (vLLM on the L4 GPUs): 1 running, ? waiting, KV cache 28% used\n"
      + "Mistral (vLLM on the DGX Spark): ? running, 0 waiting, "
      + "KV cache ?% used");
  });

test("ai tells the error of a server that is not ready", async (context) => {
  assert.match(await load(context, new Response("loading", { status: 503 }),
    new Response("not found", { status: 404 })),
  /unavailable \(HTTP 503\)\n.*unavailable \(HTTP 404\)$/);
});
