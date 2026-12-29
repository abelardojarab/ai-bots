// What an NPC's model wrote as an action, in the form the NPCs work with.
const { withSpot } = require("../approval");
const { readyStyles } = require("../construction");
const { spotIn } = require("../landoffice");

const LABEL_CHARS = 80;

// Returns a task's label in the work log.
const labelOf = ({ type, text, friend }) =>
  `${type}${text ? ` ${text}` : ""}${friend ? ` for ${friend}` : ""}`
    .slice(0, LABEL_CHARS);

// Returns text as lower-case words between single spaces.
const words = (text) =>
  ` ${text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join(" ")} `;

// Returns the ready-made style that both the job and what the model wrote
// after "build" name: "a Small Cabin" is small_cabin. undefined without one.
function styleIn(job, text) {
  const texts = [words(job), words(text)];
  return readyStyles().find((style) => {
    const name = words(style);
    return texts.every((said) => said.includes(name));
  });
}

// Returns the type and text of an action ([, type, text]). job is the text
// of the to-do that it is for, if any. A ready-made style goes up near the
// NPC, a design at the spot in its text. So when the job names a spot,
// "build" becomes a design of the job unless the job names the style too,
// and a design without a spot gets the job's.
function readAction([, name, argument], job) {
  let type = name.toLowerCase();
  if (type === "fishing") type = "fish";   // only "fish" has a handler
  let text = (argument ?? "").trim().replace(/^[<"']+|[>"'.]+$/g, "");
  const spot = job && spotIn(job);
  if (spot && type === "build") {
    const style = styleIn(job, text);
    if (!style) type = "design";
    text = style ?? job.trim().replace(/\.$/, "")
      .replace(/^(build|construct|make|create)\s+/i, "");
  } else if (spot && type === "design" && !spotIn(text)) {
    text = withSpot(text, spot);
  }
  return { type, text };
}

module.exports = { labelOf, readAction };
