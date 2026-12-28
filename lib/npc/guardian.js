// The guardian: when hostile mobs are near a player, an NPC walks over and
// fights them with a real weapon, as the night patrol does; it deletes none.
const { log, withTimeout } = require("../core");
const { MELEE, RANGED } = require("./combat");

// how far from a player a hero is sent, and how near the hero a hostile has
// to be for the hero to fight it
const COME_WITHIN = 48, FIGHT_WITHIN = 16;

// Returns whether the NPC is on a job that leaves blocks half placed
// when interrupted.
const busyBuilding = (npc) =>
  /build|design|planting|undo/.test(npc.busy?.label ?? "");

// Returns whether a hero at `from` fights the entity. Endermen are left
// alone: attacked unprovoked, they would retaliate against the town.
function isTarget({ type, name, isValid, position }, from) {
  return type === "mob" && isValid !== false && Boolean(name)
    && !name.includes("enderman")
    && (MELEE.some((kind) => name.includes(kind)) || RANGED.includes(name))
    && position.distanceTo(from) <= FIGHT_WITHIN;
}

// Returns where the player is, as the first NPC that sees them has it, or
// undefined when none does.
const playerPosition = (online, player) => online
  .map((npc) => npc.bot?.players?.[player]?.entity?.position).find(Boolean);

// Returns whether the NPC is to walk over to a player at `them`: it can
// fight, is not building, and is within 48 blocks on the ground.
function shouldCome(npc, them) {
  const me = npc.bot?.entity?.position;
  return !busyBuilding(npc) && Boolean(npc.bot?.pvp && me && them)
    && Math.hypot(me.x - them.x, me.z - them.z) <= COME_WITHIN;
}

// Returns the NPC to send: one that can come, preferring one awake; with
// none, the one to give the warning. Returns undefined for an empty list.
function chooseHero(online, them) {
  const awake = (npc) => npc.busy?.label !== "sleeping";
  const near = online.filter((npc) => shouldCome(npc, them));
  return near.find(awake) ?? near[0]
    ?? online.find((npc) => !busyBuilding(npc) && awake(npc))
    ?? online.find((npc) => !busyBuilding(npc)) ?? online[0];
}

// Warns the player of the hostile groups found. When the hero chosen can
// come, it walks over and fights the nearest hostile. A failed warning or
// walk is logged; a failed fight, unequip or sound rejects.
async function defendPlayer({ online, player, found, rcon }) {
  const them = playerPosition(online, player);
  const hero = chooseHero(online, them);
  if (!hero) return;
  const coming = shouldCome(hero, them);
  if (Date.now() - (hero.lastGuardSay ?? 0) > 60000) {
    hero.lastGuardSay = Date.now();
    const what = found.map((group) => group.replace(/^#?minecraft:/, "")
      .replace("undead", "undead monster").replace(/_/g, " ")).join(" and ");
    hero.say(`Watch out, ${player}! ${what} nearby`
      + (coming ? " - I'm coming!" : "!"), { routine: false })
      .catch((error) => log("guard", "warning failed:", error.message));
  }
  if (!coming) return;
  const { x, y, z } = them;
  await withTimeout(hero.walkRoute({ x, y, z }, { noPaths: true }), 45000)
    .catch((error) => log("guard", "walk failed:", error.message));
  // the hero may have left the game on the way
  const bot = hero.bot;
  const me = bot?.entity?.position;
  if (!me) return;
  const mob = bot.nearestEntity((entity) => isTarget(entity, me));
  if (!mob) return;
  const shoot = RANGED.includes(mob.name);
  try {
    await (shoot ? hero.shootUntilDead(mob) : hero.swordUntilDead(mob));
  } finally {
    await hero.equip("air");
  }
  if (!shoot) {
    await rcon(`execute at ${player} run playsound `
      + "minecraft:entity.player.attack.sweep player @a ~ ~ ~ 1 1");
  }
}

// Returns a function that runs `round`, and does nothing while the previous
// run is still going.
function skipWhileRunning(round) {
  let running = false;
  return async () => {
    if (running) return;
    running = true;
    try {
      await round();
    } finally {
      running = false;
    }
  };
}

module.exports = { chooseHero, defendPlayer, skipWhileRunning };
