const test = require("node:test");
const assert = require("node:assert/strict");
const { TownContext, setGlobalContext, getGlobalContext, getContext } = require("../lib/context");

test("TownContext - initializes with provided services", () => {
  const ctx = new TownContext({
    name: "Wolf Ridge",
    tickRate: 20,
    roles: { mayor: "Gemini", reporter: "Qwen" },
  });

  assert.equal(ctx.name, "Wolf Ridge");
  assert.equal(ctx.get("tickRate"), 20);
  assert.equal(ctx.has("roles"), true);
  assert.equal(ctx.has("nonExistent"), false);
  assert.deepEqual(ctx.roles, { mayor: "Gemini", reporter: "Qwen" });
});

test("TownContext - registers services dynamically", () => {
  const ctx = new TownContext({ version: "1.0" });
  const dummyService = { ping: () => "pong" };

  const returned = ctx.register("pinger", dummyService);

  assert.equal(returned, dummyService);
  assert.equal(ctx.pinger, dummyService);
  assert.equal(ctx.get("pinger").ping(), "pong");
  assert.equal(ctx.has("pinger"), true);
});

test("TownContext - isolates multiple instances without state leaking", () => {
  const ctxA = new TownContext({ city: "City A", counter: 10 });
  const ctxB = new TownContext({ city: "City B", counter: 20 });

  ctxA.counter += 5;
  ctxB.counter += 15;

  assert.equal(ctxA.city, "City A");
  assert.equal(ctxA.counter, 15);
  assert.equal(ctxB.city, "City B");
  assert.equal(ctxB.counter, 35);
});

test("TownContext - getContext resolves instance context before global", () => {
  const globalCtx = new TownContext({ source: "global" });
  const instanceCtx = new TownContext({ source: "instance" });

  setGlobalContext(globalCtx);

  // Without instance, falls back to global
  assert.equal(getGlobalContext().source, "global");
  assert.equal(getContext(null).source, "global");
  assert.equal(getContext({}).source, "global");

  // With instance.ctx, uses instance context
  const mockBot = { name: "TestBot", ctx: instanceCtx };
  assert.equal(getContext(mockBot).source, "instance");
});
