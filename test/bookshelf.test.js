const test = require("node:test");
const assert = require("node:assert/strict");
const shelf = require("../lib/bookshelf");

const NOTE = `# building good stairs

version 2 - learned by Qwen, last updated by Mistral on 2026-09-27

## Skill

Use **oak_stairs**, one step per __block__ of \`height\`.
- leave a landing
- see [the guide](http://example.com)

## Earlier versions

version 1 said something else`;

test("a note becomes a signed book without its earlier versions", () => {
  const book = shelf.noteBook(NOTE, "building-good-stairs.md");
  assert.equal(book.title, "Building good stairs");
  assert.equal(book.author, "Qwen");
  assert.equal(book.topic, "Building");
  assert.ok(book.pages.length >= 1);
  assert.match(book.pages[0], /^version 2 - learned by Qwen/);
  const text = book.pages.join("\n");
  assert.match(text, /Use oak_stairs, one step per block of height\./);
  assert.match(text, /- leave a landing\n- see the guide/);
  assert.doesNotMatch(text, /version 1 said|\*\*|__|`|#|http/);
});

test("a long title is cut to 32 characters, between words when it can be",
  () => {
    const long = shelf.noteBook("# lightning rods to protect villagers from"
      + " storms\n\ntext", "x.md");
    assert.equal(long.title, "Lightning rods to protect");
    const unbroken = shelf.noteBook(`# ${"a".repeat(40)}\n\ntext`, "x.md");
    assert.equal(unbroken.title.length, shelf.TITLE_CHARS);
    const title = (heading) =>
      shelf.noteBook(`# ${heading}\n\ntext`, "x.md").title;
    const exact = `${"b".repeat(15)} ${"c".repeat(16)}`;
    assert.equal(title(exact), exact.replace(/^b/, "B"), "32 fit whole");
    assert.equal(title(`${exact} more`), exact.replace(/^b/, "B"),
      "a word ending at 32 is kept");
  });

test("a note with no heading or author is named by its file, the town's",
  () => {
    const book = shelf.noteBook("plain text", "my-note.md");
    assert.equal(book.title, "My-note");
    assert.equal(book.author, "the town");
  });

test("the topic comes from the title before the text", () => {
  const topic = (title, text) =>
    shelf.noteBook(`# ${title}\n\n${text}`, "x.md").topic;
  assert.equal(topic("Mining", "we put rails in the mine"), "Mining");
  assert.equal(topic("Odd jobs", "a hopper sorts it"), "Redstone");
  assert.equal(topic("More notes", "nothing here"), "Town life");
});

test("pages fit the page, break between words and keep line breaks", () => {
  const text = Array.from({ length: 300 }, (_, i) => `w${i}`).join(" ");
  const pages = shelf.paginate(`${text}\n\nend`, "x");
  assert.ok(pages.length > 1);
  for (const page of pages) {
    assert.ok(shelf.linesOf(page) <= shelf.PAGE_LINES, page);
  }
  assert.equal(pages.join(" ").replace(/\s+/g, " "), `${text} end`);
  assert.deepEqual(shelf.paginate("a b\nc\n\nd", "x"), ["a b\nc\n\nd"]);
  // a blank line between paragraphs takes a line of the page too
  const paragraphs = Array.from({ length: 20 }, () => "a").join("\n\n");
  assert.equal(shelf.paginate(paragraphs, "x").length, 3);
});

test("no page is empty, even for empty text or a word too long for a page",
  () => {
    assert.deepEqual(shelf.paginate("", "x"), []);
    const pages = shelf.paginate(`${"z".repeat(400)} tail`, "x");
    assert.deepEqual(pages, ["z".repeat(400), "tail"]);
    assert.deepEqual(shelf.paginate("a  \n\n", "x"), ["a"]);
    assert.deepEqual(shelf.paginate("a\n\nb\n", "x", true), ["a\n\nb"]);
    assert.deepEqual(shelf.paginate("a\n \nb", "x", true), ["a\n\nb"]);
    assert.deepEqual(shelf.paginate("   ", "x", true), []);
    assert.deepEqual(shelf.paginate("a\n ", "x", true), ["a"]);
  });

test("a list keeps each line whole on one page", () => {
  const list = Array.from({ length: 40 }, (_, i) =>
    `${i}.1 a title that is long enough to wrap twice here`).join("\n");
  const pages = shelf.paginate(list, "x", true);
  assert.ok(pages.length > 1);
  for (const line of pages.join("\n").split("\n")) {
    assert.match(line,
      /^\d+\.1 a title that is long enough to wrap twice here$/);
  }
});

test("a book of 100 pages is kept; a longer one says where the rest is",
  () => {
    const pageOf = Array.from({ length: shelf.PAGE_LINES }, () => "x")
      .join("\n");
    const hundred = Array.from({ length: shelf.MAX_PAGES }, () => pageOf);
    const kept = shelf.paginate(hundred.join("\n"), "x", true);
    assert.equal(kept.length, shelf.MAX_PAGES);
    assert.equal(kept.at(-1), pageOf);
    const text = Array.from({ length: 9000 }, () => "word").join(" ");
    const pages = shelf.paginate(text, "skills/big.md");
    assert.equal(pages.length, shelf.MAX_PAGES);
    assert.equal(pages.at(-1), "The rest is in skills/big.md.");
  });

test("books go on shelves six at a time by topic and title, and the index"
  + " says where", () => {
  const book = (title, topic) => ({ title, topic, author: "x", pages: [] });
  const books = shelf.arrange([book("b", "Mining"), book("z", "Redstone"),
    book("t", "Town life"), book("a", "Mining"),
    ...Array.from({ length: 5 }, (_, i) => book(`r${i}`, "Redstone"))]);
  assert.deepEqual(books.map((one) => one.title),
    ["r0", "r1", "r2", "r3", "r4", "z", "a", "b", "t"]);
  assert.deepEqual([books[5].shelf, books[5].slot], [0, 5]);
  assert.deepEqual([books[6].shelf, books[6].slot], [1, 0]);
  const index = shelf.indexBook(books).pages.join("\n");
  assert.match(index, /REDSTONE\n1\.1 r0/);
  assert.match(index, /MINING\n2\.1 a\n2\.2 b\n\nTOWN LIFE\n2\.3 t/);
});

test("lessons are newest first, undated last, each with its bot", () => {
  const book = shelf.lessonsBook([
    { by: "Qwen", text: "old", at: "2026-01-01" }, { text: "?" },
    { by: "Mistral", text: "new", at: "2026-02-01" }]);
  assert.deepEqual(book.pages, ["Mistral: new\n\nQwen: old\n\nsomeone: ?"]);
  assert.deepEqual(shelf.lessonsBook([]).pages, ["No lessons yet."]);
});

test("lines are counted as the game wraps them, between words", () => {
  assert.equal(shelf.linesOf(""), 1);
  assert.equal(shelf.linesOf("a\n\nb"), 3);
  assert.equal(shelf.linesOf("stairs stairs"), 1);
  assert.equal(shelf.linesOf("stairs stairs stairs"), 2);
  assert.equal(shelf.linesOf("x".repeat(19)), 1);
  assert.equal(shelf.linesOf("x".repeat(20)), 2);
  assert.equal(shelf.linesOf(`ab ${"x".repeat(38)} cd`), 4);
  assert.equal(shelf.linesOf(`${"a".repeat(16)} bb`), 1, "19 fit a line");
  assert.equal(shelf.linesOf(`${"x".repeat(20)} cd`), 2,
    "a word goes on after a broken one");
});

test("prose of mid-length words still fits each page", () => {
  const prose = Array.from({ length: 200 }, (_, i) =>
    ["stairs", "landing", "railings"][i % 3]).join(" ");
  const pages = shelf.paginate(prose, "x");
  assert.ok(pages.length > 1);
  for (const page of pages) {
    assert.ok(shelf.linesOf(page) <= shelf.PAGE_LINES, page);
  }
});

// a dash, accented letters and a check mark: two and three UTF-8 bytes
const ACCENTED = "\u2014 \u00fcn\u00efc\u00f8d\u00e9 \u2713";

test("a book is written in commands under the byte limit, in page order",
  () => {
    const pages = Array.from({ length: 30 }, (_, i) =>
      `page ${i} "quoted" back\\slash ${ACCENTED}\nline`);
    const title = '"'.repeat(shelf.TITLE_CHARS);
    const commands = shelf.bookCommands({ title, author: "A", pages },
      [-1000, 133, -1000], 4);
    assert.ok(commands.length > 1);
    assert.match(commands[0],
      /^item replace block -1000 133 -1000 container\.4 with /);
    assert.match(commands[0],
      new RegExp('pages:\\["page 0 \\\\"quoted\\\\" back\\\\\\\\slash '
        + `${ACCENTED}\\\\nline"`));
    for (const command of commands.slice(1)) {
      assert.match(command, /mode:"append"/);
    }
    for (const command of commands) {
      assert.ok(Buffer.byteLength(command) <= shelf.COMMAND_BYTES);
    }
    const order = commands.join("").match(/"page \d+/g)
      .map((text) => Number(text.slice(6)));
    assert.deepEqual(order, pages.map((_, i) => i));
  });

test("a book with no pages gets one empty page", () => {
  const commands = shelf.bookCommands({ title: "T", author: "A", pages: [] },
    [0, 0, 0], 0);
  assert.equal(commands.length, 1);
  assert.match(commands[0], /pages:\[""\]/);
});

test("a page too big for one command is cut short to fit", () => {
  const huge = "\u2713".repeat(515);
  const title = "T".repeat(shelf.TITLE_CHARS);
  const commands = shelf.bookCommands(
    { title, author: "A", pages: [huge, "next"] }, [0, 0, 0], 0);
  assert.ok(commands.length >= 1);
  for (const command of commands) {
    assert.ok(Buffer.byteLength(command) <= shelf.COMMAND_BYTES);
  }
  assert.match(commands[0], /pages:\["\u2713+"[,\]]/);
  // 355 check marks would not fit: it keeps the most that do, cutting
  // ten characters at a time
  assert.equal(commands[0].match(/\u2713/g).length, 345);
  assert.match(commands.at(-1), /"next"\]/);
});

test("a page is never cut inside a character", () => {
  const emoji = "\u{1F600}".repeat(270) + "a";
  const commands = shelf.bookCommands(
    { title: "T", author: "A", pages: [emoji] }, [0, 0, 0], 0);
  assert.equal(commands.length, 1);
  assert.match(commands[0], /\u{1F600}/u);
  assert.doesNotMatch(commands[0], /[\ud800-\udbff](?![\udc00-\udfff])/);
  assert.ok(Buffer.byteLength(commands[0]) <= shelf.COMMAND_BYTES);
});

test("a title and author too big for any page are refused", () => {
  assert.throws(() => shelf.bookCommands(
    { title: "T", author: "A".repeat(1200), pages: ["p"] }, [0, 0, 0], 0),
  RangeError);
});
