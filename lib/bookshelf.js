// The Town Knowledge room on the y 133 floor of the science tower
// library: the bots' skill notes (skills/*.md) as signed books in
// chiseled bookshelves, grouped by topic, an index and the lessons list
// on two lecterns. This file turns notes into books (pure) and gives
// the commands that put a book in a shelf slot.

// a page shows about 14 lines of 19 characters
const LINE_CHARS = 19;
const PAGE_LINES = 14;
const MAX_PAGES = 100;
const TITLE_CHARS = 32;
const SHELF_SLOTS = 6;
// one RCON packet carries about 1400 bytes: keep each command under this
const COMMAND_BYTES = 1200;
const words = (list) => new RegExp(`\\b(${list.join("|")})\\b`);
const TOPICS = [
  ["Redstone", words(["redstone", "hoppers?", "pistons?", "automat\\w*",
    "smelt\\w*", "sorters?", "rails?"])],
  ["Farming", words(["farms?", "crops?", "gardens?", "animals?", "apiar\\w*",
    "bees?", "compost\\w*", "cuisine", "food"])],
  ["Mining", words(["mining", "mines?", "ores?", "diamonds?", "deepslate",
    "quarr\\w*"])],
  ["Travel", words(["travel", "routes?", "roads?", "paths?", "maps?",
    "compass\\w*", "trains?", "boats?", "canals?", "elytra"])],
  ["Building", words(["build\\w*", "stairs?", "houses?", "walls?", "towers?",
    "design", "interiors?", "roofs?", "bridges?"])],
];
const OTHER = "Town life";

// Returns the topic a note belongs to, from its title, else its text.
function topicOf(title, text) {
  const all = `${title} ${text}`.toLowerCase();
  const hit = TOPICS.find(([, pattern]) => pattern.test(title.toLowerCase()))
    ?? TOPICS.find(([, pattern]) => pattern.test(all));
  return hit ? hit[0] : OTHER;
}

// Returns the screen lines text takes on a page, as the game wraps it
// at LINE_CHARS characters: between words, a word longer than a line
// broken across lines; an empty line still takes one.
function linesOf(text) {
  let count = 0;
  for (const line of text.split("\n")) {
    let lines = 1, used = 0;
    for (const word of line.split(" ").filter(Boolean)) {
      if (used && used + 1 + word.length <= LINE_CHARS) {
        used += 1 + word.length;
        continue;
      }
      if (used) lines++;
      lines += Math.ceil(word.length / LINE_CHARS) - 1;
      used = (word.length - 1) % LINE_CHARS + 1;
    }
    count += lines;
  }
  return count;
}

// Returns text cut into pages of at most PAGE_LINES screen lines, broken
// between words (between lines with wholeLines, for lists); line breaks
// and paragraph breaks are kept, and no page is empty (blank lines are
// dropped); a word, or with wholeLines a line, taller than a page has
// a page of its own and runs over it. A text that needs more than
// MAX_PAGES pages ends with a page saying where the rest is (more).
function paginate(text, more, wholeLines = false) {
  const pages = [];
  let page = "";
  const add = (word, gap) => {
    const next = page ? page + gap + word : word;
    if (linesOf(next) > PAGE_LINES && page) {
      pages.push(page);
      page = word;
    } else {
      page = next;
    }
  };
  text.split(/\n\s*\n/).forEach((paragraph) => {
    paragraph.split("\n").forEach((line, l) => {
      const pieces = wholeLines ? [line.trim()].filter(Boolean)
        : line.split(/\s+/).filter(Boolean);
      pieces.forEach((word, w) =>
        add(word, w ? " " : l ? "\n" : "\n\n"));
    });
  });
  if (page) pages.push(page);
  if (pages.length <= MAX_PAGES) return pages;
  return [...pages.slice(0, MAX_PAGES - 1), `The rest is in ${more}.`];
}

// Returns the plain text of markdown: no heading marks, bold marks
// (** and __) or code ticks, links as their text.
function plain(markdown) {
  return markdown.replace(/^#+\s*/gm, "").replace(/\*\*|__|`/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
}

// Returns a title of at most TITLE_CHARS characters (the game's limit),
// cut between words when it can be.
function shorten(title) {
  if (title.length <= TITLE_CHARS) return title;
  const cut = title.slice(0, TITLE_CHARS + 1).replace(/\s+\S*$/, "");
  return cut.slice(0, TITLE_CHARS);
}

// Returns the book for a skill note (its markdown and file name):
// { title, author, topic, pages }. The title is the note's heading (or
// its file name), the author the bot that learned it ("learned by
// <name>", else "the town"), and the pages the note without its
// "Earlier versions" section.
function noteBook(markdown, file) {
  const heading = markdown.match(/^#\s+(.+)$/m)?.[1]
    ?? file.replace(/\.md$/, "");
  const title = heading.trim();
  const author = markdown.match(/learned by ([A-Za-z0-9_]+)/)?.[1]
    ?? "the town";
  const body = plain(markdown.split(/^## Earlier versions/m)[0]
    .replace(/^#\s+.+$/m, ""));
  const name = title.charAt(0).toUpperCase() + title.slice(1);
  return { title: shorten(name), author, topic: topicOf(title, body),
    pages: paginate(body, `skills/${file}`) };
}

// Returns the lessons book: newest lesson first (undated ones last),
// each with the bot that learned it.
function lessonsBook(lessons) {
  const text = [...lessons]
    .sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")))
    .map((lesson) => `${lesson.by ?? "someone"}: ${lesson.text}`)
    .join("\n\n");
  return { title: "Lessons learned", author: "the town",
    pages: paginate(text || "No lessons yet.", "lessons.json") };
}

// Returns the books in shelf order (by topic, then title), each with
// its place { shelf, slot }: SHELF_SLOTS books to a shelf.
function arrange(books) {
  const order = [...TOPICS.map(([topic]) => topic), OTHER];
  return [...books]
    .sort((a, b) => order.indexOf(a.topic) - order.indexOf(b.topic)
      || a.title.localeCompare(b.title))
    .map((book, i) => ({ ...book, shelf: Math.floor(i / SHELF_SLOTS),
      slot: i % SHELF_SLOTS }));
}

// Returns the index book of arranged books: by topic, which shelf and
// which of its books each is.
function indexBook(arranged) {
  const lines = [];
  let topic = null;
  for (const book of arranged) {
    if (book.topic !== topic) {
      topic = book.topic;
      lines.push(`\n\n${topic.toUpperCase()}`);
    }
    lines.push(`\n${book.shelf + 1}.${book.slot + 1} ${book.title}`);
  }
  lines.unshift("Shelf.book, e.g. 2.5 is book 5 on shelf 2.\nShelves 1-12:"
    + " lower row from the north end; 13-24: the row above.\nBooks 1-3:"
    + " a shelf's top row; 4-6: its bottom row, from the left.");
  return { title: "Town Knowledge index", author: "the town",
    pages: paginate(lines.join(""), "skills/index.json", true) };
}

const quote = (text) => `"${String(text).replace(/\\/g, "\\\\")
  .replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
const bytes = (text) => Buffer.byteLength(text, "utf8");

// Returns the commands that write book into slot of the block at
// [x, y, z] (a shelf): one that puts the book with its first pages
// there, then ones that append the rest, each at most COMMAND_BYTES
// bytes (UTF-8); a page too big for a command on its own (multi-byte
// text) is cut short, never inside a character. A book with no pages
// gets one empty page. Throws a RangeError when the title and author
// alone leave no room for a page.
function bookCommands(book, [x, y, z], slot) {
  const where = `block ${x} ${y} ${z} container.${slot}`;
  const first = (pages) => `item replace ${where} with minecraft:`
    + `written_book[written_book_content={title:${quote(book.title)},`
    + `author:${quote(book.author)},pages:[${pages.join(",")}]}]`;
  const more = (pages) => `item modify ${where} {function:`
    + `"minecraft:set_written_book_pages",mode:"append",`
    + `pages:[${pages.join(",")}]}`;
  if (bytes(first([quote("")])) > COMMAND_BYTES) {
    throw new RangeError(`no room for a page in "${book.title}"`);
  }
  const commands = [];
  let group = [];
  const command = () => (commands.length ? more : first)(group);
  // the first command is the longer one, so a page that fits it fits
  // either; characters are dropped whole, ten at a time
  const fit = (page) => {
    let characters = Array.from(page);
    while (bytes(first([quote(characters.join(""))])) > COMMAND_BYTES) {
      characters = characters.slice(0, -10);
    }
    return quote(characters.join(""));
  };
  for (const page of book.pages.map(fit)) {
    const grown = [...group, page];
    const fits = bytes((commands.length ? more : first)(grown))
      <= COMMAND_BYTES;
    if (!fits) {
      commands.push(command());
      group = [page];
    } else {
      group = grown;
    }
  }
  if (!group.length) group = [quote("")];
  commands.push(command());
  return commands;
}

module.exports = {
  noteBook, lessonsBook, indexBook, arrange, paginate, linesOf,
  bookCommands, PAGE_LINES, MAX_PAGES, COMMAND_BYTES, TITLE_CHARS,
};
