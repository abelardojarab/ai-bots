// When rcon() reads the server's password, and what it does without one.
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const Module = require("node:module");
const net = require("node:net");
const { rcon } = require("../lib/core");

test("a command logs in with the password, and is lost without the file",
  async (t) => {
    let secrets = () => { throw new Error("no such file"); };
    const load = Module._load, sent = [];
    t.mock.method(Module, "_load", (request, ...rest) =>
      request === "/secrets/secrets.js" ? secrets() : load(request, ...rest));
    const socket = new EventEmitter();
    // the shared connection must not outlive the test's socket
    socket.on("error", () => {});
    t.after(() => socket.emit("error", new Error("the test is over")));
    t.mock.method(net, "createConnection", (port, host, connected) => {
      setImmediate(connected);
      // the server repeats each packet, with its id, as the answer
      socket.write = (packet) => {
        sent.push(packet.toString("utf8", 12, packet.length - 2));
        setImmediate(() => socket.emit("data", packet));
      };
      return socket;
    });
    assert.equal(await rcon("list"), null);
    assert.equal(net.createConnection.mock.callCount(), 0);
    secrets = () => ({ RCON_PASSWORD: "hunter2" });
    assert.equal(await rcon("list"), "list");
    assert.deepEqual(sent, ["hunter2", "list"]);
  });
