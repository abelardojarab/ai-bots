// Debris on the town's paths: dirt, sand or gravel dropped on a path
// cell, or a path cell turned to sand or gravel. The maintenance round
// digs the debris away (shovel for soft blocks, pickaxe for rubble)
// and lays the cell back as dirt path.

// a grass block on a path is a dirt pile that grassed over
const SOFT = new RegExp("^(dirt|grass_block|coarse_dirt|rooted_dirt|sand"
  + "|red_sand|gravel|mud)$");
const RUBBLE = /^(cobblestone|cobbled_deepslate|netherrack)$/;
// what a path cell may have turned into and still be laid back as path;
// mapped path cells are laid as dirt path (lib/cityworks.js), so gravel
// there is damage, though gravel elsewhere counts as road paving
const WORN = new RegExp("^(air|grass_block|dirt|coarse_dirt|farmland|water"
  + "|short_grass|mud|rooted_dirt|sand|red_sand|gravel)$");
const OPEN = /^(air|light|short_grass|tall_grass)$/;

// Returns what to do at a path cell: { clear, tool, pave }. clear lists
// the heights over the cell (1, 2) to dig, top first so sand and gravel
// do not fall into the gap; tool is "pickaxe" when any of it is rubble,
// "shovel" when it is all soft, null when there is nothing to dig; pave
// is whether to lay the cell as dirt path. surface is the block at the
// cell, above the two blocks over it. An unloaded block (undefined) is
// never dug, and one right over the cell does not stop the paving. A
// cell that is neither path nor worn path (a floor, a street) is left
// alone, whatever lies on it.
function pathRepair(surface, above) {
  if (surface !== "dirt_path" && !WORN.test(surface ?? "")) {
    return { clear: [], tool: null, pave: false };
  }
  const clear = [];
  let tool = null;
  for (const [index, name] of above.entries()) {
    const soft = SOFT.test(name ?? ""), rubble = RUBBLE.test(name ?? "");
    if (!soft && !rubble) break;
    clear.unshift(index + 1);
    if (rubble) tool = "pickaxe";
    else tool ??= "shovel";
  }
  // only the block right over the cell decides: an arch higher up is fine
  const open = clear.length > 0 || above[0] === undefined
    || OPEN.test(above[0]);
  return { clear, tool, pave: surface !== "dirt_path" && open };
}

module.exports = { pathRepair };
