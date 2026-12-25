const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { KnowledgeRoom } = require("../lib/knowledgeroom");

const NOTE = (name) => `# ${name}\n\nlearned by Qwen\n\nsome text`;

// a bots' folder with the given notes and lessons, in a temporary folder
function folder({ notes = ["mining"], lessons = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "room-"));
  if (notes) {
    fs.mkdirSync(path.join(root, "skills"));
    for (const name of notes) {
      fs.writeFileSync(path.join(root, "skills", `${name}.md`), NOTE(name));
    }
  }
  if (lessons) {
    fs.writeFileSync(path.join(root, "lessons.json"), JSON.stringify(
      { lessons: [{ by: "Mistral", text: "look first", at: "2026-01-01" }] }));
  }
  return root;
}
// an RCON stub that records commands and answers as the server does;
// fail(command) makes it answer with an error instead
function server(fail = () => false) {
  const sent = [];
  const rcon = async (command) => {
    sent.push(command);
    if (fail(command)) return "That position is not loaded";
    if (/^item (replace|modify)/.test(command)) return "Replaced a slot";
    return "Modified block data";
  };
  return { sent, rcon };
}
const copiedTo = (sent, lectern) =>
  sent.some((command) => command.startsWith(`data modify block ${lectern}`));
const room = (root, rcon) =>
  new KnowledgeRoom({ root, rcon, today: () => "2026-12-20" });

test("the first pass writes every book and both lecterns", async () => {
  const root = folder({ notes: ["mining", "farms"] });
  const { sent, rcon } = server();
  assert.equal(await room(root, rcon).refresh(), 4);
  assert.equal(sent.filter((command) => /written_book_content=\{title:"Farms"/
    .test(command)).length, 1);
  assert.equal(sent.filter((command) => /^data modify block 31 133 (27|36) Book/
    .test(command)).length, 2);
});

test("a second pass writes nothing; a changed note is rewritten", async () => {
  const root = folder();
  await room(root, server().rcon).refresh();
  const again = server();
  assert.equal(await room(root, again.rcon).refresh(), 0);
  assert.equal(again.sent.length, 0);
  fs.writeFileSync(path.join(root, "skills", "mining.md"),
    NOTE("mining") + " more");
  assert.equal(await room(root, server().rcon).refresh(), 1);
});

test("a slot no book uses any more is emptied", async () => {
  const root = folder({ notes: ["mining", "farms"] });
  await room(root, server().rcon).refresh();
  fs.unlinkSync(path.join(root, "skills", "mining.md"));
  const { sent, rcon } = server();
  assert.equal(await room(root, rcon).refresh(), 1, "only the index");
  assert.ok(sent.includes(
    "item replace block 28 133 26 container.1 with minecraft:air"));
});

test("a book the server did not take is written on a later pass",
  async () => {
    const root = folder();
    const shelfDown = server((command) => / 28 133 26 container\.0 /
      .test(command));
    assert.equal(await room(root, shelfDown.rcon).refresh(), 2);
    const { sent, rcon } = server();
    assert.equal(await room(root, rcon).refresh(), 1);
    assert.ok(sent.length > 0);
    assert.match(sent[0], /^item replace block 28 133 26 container\.0 with/);
  });

test("a book written only in part is emptied when no longer wanted",
  async () => {
    const root = folder({ notes: ["mining", "zz"] });
    fs.writeFileSync(path.join(root, "skills", "zz.md"),
      `# zz\n\n${"word ".repeat(2000)}`);
    const cut = server((command) => /^item modify/.test(command)
      && / container\.1 /.test(command));
    await room(root, cut.rcon).refresh();
    fs.unlinkSync(path.join(root, "skills", "zz.md"));
    const { sent, rcon } = server();
    await room(root, rcon).refresh();
    assert.ok(sent.includes(
      "item replace block 28 133 26 container.1 with minecraft:air"));
  });

test("a lectern's book goes through the staging slot, left empty", async () => {
  const root = folder();
  // the lessons' lectern (the last one written) fails
  const lecternDown = server((command) => /^data modify block 31 133 36/
    .test(command));
  // the shelf book and the index; not the lessons
  assert.equal(await room(root, lecternDown.rcon).refresh(), 2);
  const staging = lecternDown.sent
    .filter((command) => / 28 134 37 container\.5 /.test(command));
  assert.ok(staging.length >= 2);
  assert.match(staging.at(-1), /with minecraft:air$/);
  const { sent, rcon } = server();
  assert.equal(await room(root, rcon).refresh(), 1);
  assert.ok(copiedTo(sent, "31 133 36"));
});

test("no notes folder means no books, and no crash", async () => {
  const root = folder({ notes: null, lessons: false });
  const { rcon } = server();
  const knowledge = room(root, rcon);
  assert.equal(knowledge.books().shelved.length, 0);
  assert.equal(await knowledge.refresh(), 2);
  assert.equal(fs.existsSync(path.join(root, "backups")), false,
    "nothing to back up");
});

test("a book pass backs the notes up first", async () => {
  const root = folder({ notes: null });
  const day = path.join(root, "backups", "knowledge", "2026-12-20");
  const seen = [];
  const { rcon } = server((command) => {
    seen.push(fs.existsSync(day));
    return false;
  });
  await room(root, rcon).refresh();
  assert.ok(seen.length > 0 && seen.every(Boolean), "backed up before");
  assert.deepEqual(fs.readdirSync(day), ["lessons.json"]);
});

test("the notes are backed up once a day, 14 days kept, other folders left",
  () => {
    const root = folder();
    const backups = path.join(root, "backups", "knowledge");
    fs.mkdirSync(backups, { recursive: true });
    for (let day = 1; day <= 14; day++) {
      const date = `2026-11-${String(day).padStart(2, "0")}`;
      fs.mkdirSync(path.join(backups, date));
    }
    fs.mkdirSync(path.join(backups, "notes-by-hand"));
    room(root, server().rcon).backup();
    const today = path.join(backups, "2026-12-20");
    assert.ok(fs.existsSync(path.join(today, "skills", "mining.md")));
    assert.ok(fs.existsSync(path.join(today, "lessons.json")));
    assert.equal(fs.existsSync(path.join(backups, "2026-11-01")), false);
    assert.ok(fs.existsSync(path.join(backups, "2026-11-02")));
    assert.ok(fs.existsSync(path.join(backups, "notes-by-hand")));
    fs.writeFileSync(path.join(root, "skills", "mining.md"), "changed");
    room(root, server().rcon).backup();
    assert.equal(fs.readFileSync(path.join(today, "skills", "mining.md"),
      "utf8"), NOTE("mining"));
  });

test("a copy a crash left part made is cleared, and none is left behind",
  () => {
    const root = folder();
    const backups = path.join(root, "backups", "knowledge");
    // left by a crash on an earlier day
    fs.mkdirSync(path.join(backups, ".tmp", "skills"), { recursive: true });
    fs.writeFileSync(path.join(backups, ".tmp", "skills", "stale.md"), "old");
    room(root, server().rcon).backup();
    assert.deepEqual(fs.readdirSync(backups), ["2026-12-20"]);
    assert.equal(fs.existsSync(path.join(backups, "2026-12-20", "skills",
      "stale.md")), false);
  });

test("fewer than 14 days of backups are all kept", () => {
  const root = folder();
  const backups = path.join(root, "backups", "knowledge");
  fs.mkdirSync(backups, { recursive: true });
  for (let day = 1; day <= 12; day++) {
    fs.mkdirSync(path.join(backups, `2026-11-${String(day).padStart(2, "0")}`));
  }
  room(root, server().rcon).backup();
  assert.equal(fs.readdirSync(backups).length, 13);
});

test("a backup that failed part way is made again on the next pass", () => {
  const root = folder();
  const knowledge = room(root, server().rcon);
  const copy = fs.copyFileSync;
  fs.copyFileSync = () => { throw new Error("disk full"); };
  try {
    assert.throws(() => knowledge.backup(), /disk full/);
  } finally {
    fs.copyFileSync = copy;
  }
  const backups = path.join(root, "backups", "knowledge");
  assert.deepEqual(fs.readdirSync(backups), []);
  knowledge.backup();
  assert.ok(fs.existsSync(path.join(backups, "2026-12-20", "lessons.json")));
});

test("the shelves hold at most 143 books (one slot is for staging)", () => {
  const notes = Array.from({ length: 150 }, (_, i) => `note${i}`);
  const root = folder({ notes });
  assert.equal(room(root, server().rcon).books().shelved.length, 143);
});

test("a lectern is not counted done while the staging slot is not empty",
  async () => {
    const root = folder();
    let once = true;
    const stuck = server((command) => command
      === "item replace block 28 134 37 container.5 with minecraft:air"
      && once && !(once = false));
    await room(root, stuck.rcon).refresh();
    const { sent, rcon } = server();
    await room(root, rcon).refresh();
    assert.ok(copiedTo(sent, "31 133 27"));
  });

test("a book not written into the staging slot is not copied", async () => {
  const root = folder();
  const { sent, rcon } = server((command) =>
    /^item replace block 28 134 37 container\.5 with minecraft:written/
      .test(command));
  await room(root, rcon).refresh();
  assert.equal(sent.some((command) => /^data modify/.test(command)), false);
});

test("only notes (.md) become books, and lessons may be missing", () => {
  const root = folder({ lessons: false });
  fs.writeFileSync(path.join(root, "skills", "index.json"), "{}");
  fs.writeFileSync(path.join(root, "lessons.json"), "{}");
  const books = room(root, server().rcon).books();
  assert.equal(books.shelved.length, 1);
  assert.deepEqual(books.lessons.pages, ["No lessons yet."]);
});

test("a book the server took none of is not emptied later", async () => {
  const root = folder({ notes: ["mining", "farms"] });
  const firstDown = server((command) =>
    /^item replace block 28 133 26 container\.1 with minecraft:written/
      .test(command));
  await room(root, firstDown.rcon).refresh();
  fs.unlinkSync(path.join(root, "skills", "mining.md"));
  const { sent, rcon } = server();
  await room(root, rcon).refresh();
  assert.equal(sent.includes(
    "item replace block 28 133 26 container.1 with minecraft:air"), false);
});

test("a lectern whose slot number was not dropped is copied again",
  async () => {
    const root = folder();
    const removeDown = server((command) =>
      command === "data remove block 31 133 27 Book.Slot");
    await room(root, removeDown.rcon).refresh();
    const { sent, rcon } = server();
    await room(root, rcon).refresh();
    assert.ok(copiedTo(sent, "31 133 27"));
  });

test("a lectern copy is done when nothing changed or no slot is left",
  async () => {
    for (const [copy, drop] of [["Modified block data", "Found no elements"],
      ["Nothing changed. The specified properties already have these values",
        "Modified block data"]]) {
      const root = folder();
      const rcon = async (command) => (/^item/.test(command)
        ? "Replaced a slot"
        : /^data remove/.test(command) ? drop : copy);
      await room(root, rcon).refresh();
      const again = server();
      await room(root, again.rcon).refresh();
      assert.equal(again.sent.length, 0, copy);
    }
  });

test("a book written in part is retried, and not counted till whole",
  async () => {
    const root = folder({ notes: ["mining", "zz"] });
    fs.writeFileSync(path.join(root, "skills", "zz.md"),
      `# zz\n\n${"word ".repeat(2000)}`);
    const cut = server((command) => /^item modify/.test(command)
      && / 28 133 26 container\.1 /.test(command));
    assert.equal(await room(root, cut.rcon).refresh(), 3);
    const { sent, rcon } = server();
    assert.equal(await room(root, rcon).refresh(), 1);
    assert.ok(sent.some((command) => command.startsWith(
      "item replace block 28 133 26 container.1 with minecraft:written")));
  });

test("a lectern book staged only in part is not copied, and the staging"
  + " slot is emptied", async () => {
  const root = folder();
  const lessons = Array.from({ length: 200 }, (_, i) =>
    ({ by: "Qwen", text: `lesson ${i} ${"word ".repeat(20)}`, at: "2026" }));
  fs.writeFileSync(path.join(root, "lessons.json"),
    JSON.stringify({ lessons }));
  const { sent, rcon } = server((command) => /^item modify/.test(command)
    && / 28 134 37 container\.5 /.test(command));
  assert.equal(await room(root, rcon).refresh(), 2);
  assert.equal(copiedTo(sent, "31 133 36"), false);
  // the lessons come last: the slot's last command empties it
  const staging = sent.filter((command) => / 28 134 37 container\.5 /
    .test(command));
  assert.ok(staging.length >= 3, "the index's two, then the lessons'");
  assert.match(staging.at(-1), /with minecraft:air$/);
});

test("a lectern left part way is rewritten even for its old book",
  async () => {
    const root = folder();
    await room(root, server().rcon).refresh();
    const file = path.join(root, "lessons.json");
    const before = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, JSON.stringify({ lessons: [] }));
    // the new lessons reach the lectern, then the staging slot stays
    const air = "item replace block 28 134 37 container.5 with minecraft:air";
    await room(root, server((command) => command === air).rcon).refresh();
    fs.writeFileSync(file, before);
    const { sent, rcon } = server();
    await room(root, rcon).refresh();
    assert.ok(copiedTo(sent, "31 133 36"), "the old lessons again");
    assert.ok(sent.includes(air));
  });

test("what a pass did is kept when a command throws part way", async () => {
  const root = folder({ notes: ["mining", "zz"] });
  fs.writeFileSync(path.join(root, "skills", "zz.md"),
    `# zz\n\n${"word ".repeat(2000)}`);
  const rcon = async (command) => {
    if (/^item modify/.test(command) && / container\.1 /.test(command)) {
      throw new Error("connection lost");
    }
    return "Replaced a slot";
  };
  await assert.rejects(room(root, rcon).refresh(), /connection lost/);
  fs.unlinkSync(path.join(root, "skills", "zz.md"));
  const { sent, rcon: after } = server();
  await room(root, after).refresh();
  assert.equal(sent.some((command) => / container\.0 with minecraft:/
    .test(command)), false, "the first book was kept as written");
  assert.ok(sent.includes(
    "item replace block 28 133 26 container.1 with minecraft:air"),
  "the part-written book is emptied");
});
