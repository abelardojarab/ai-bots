// Which blocks a building site may have on it and under it.

// blocks to walk through; a build may take their place
const PASSABLE = new Set(["air", "cave_air", "short_grass", "tall_grass",
  "fern", "large_fern", "dead_bush", "snow", "water", "light"]);
const FLOWER = new RegExp("^(.*flower.*|poppy|dandelion|.*tulip|oxeye_daisy"
  + "|azure_bluet|allium)$");
const SITE_CLEAR = (name) => PASSABLE.has(name) || FLOWER.test(name);
const OPEN_GROUND = new Set(["grass_block", "dirt", "coarse_dirt", "podzol",
  "sand", "red_sand", "gravel", "stone", "snow_block", "polished_andesite",
  "moss_block"]);

module.exports = { PASSABLE, SITE_CLEAR, OPEN_GROUND };
