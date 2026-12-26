// What stands at a place in the world, as cheaply as it can be known.
const { rcon } = require("./core");
const { getGlobalContext } = require("./context");

// the block tags asked about, as names in the bots' view
const TAGS = {
  "#air": /^(air|cave_air|void_air)$/,
  "#wooden_doors": /^(?!iron_|.*copper_)\w+_door$/,
};

// Returns whether the block at x y z is what: a name or one of TAGS, with
// states if they matter, as in "wheat[age=7]". The bots' own view answers;
// the server is asked over RCON only about a place that no bot has loaded.
// Returns null when its reply is lost or does not say, and rejects a tag
// that is not in TAGS. The view may lag a tick behind a setblock, so a place
// is asked about before it is changed.
async function blockIs(x, y, z, what) {
  const [, name, states] = what.match(/^([^[]+)(?:\[(.*)\])?$/);
  if (name.startsWith("#") && !TAGS[name]) throw new Error(`no tag ${name}`);
  const block = getGlobalContext().team.blockAt(x, y, z);
  if (block) {
    if (!(TAGS[name]?.test(block.name) ?? block.name === name)) return false;
    const has = states ? block.getProperties() : {};
    return (states?.split(",") ?? []).every((state) => {
      const [key, value] = state.split("=");
      return String(has[key]) === value;
    });
  }
  const id = what.replace(/^(#?)/, "$1minecraft:");
  const reply = await rcon(`execute if block ${x} ${y} ${z} ${id}`);
  return reply?.includes("passed") ? true
    : reply?.includes("failed") ? false : null;
}

module.exports = { blockIs };
