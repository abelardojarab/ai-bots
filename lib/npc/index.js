// Aggregated NPC subsystem: dialogue, movement, activities, and task actions.
const { dialogueMethods, FACTS, YES, NO } = require("./dialogue");
const { movementMethods } = require("./movement");
const { activitiesMethods } = require("./activities");
const { actionMethods, EXTRA, LEDGER } = require("./actions");
const { wayfindingMethods } = require("./wayfinding");
const { pathRepairMethods } = require("./pathrepair");
const { stewardshipMethods } = require("./stewardship");
const { combatMethods } = require("./combat");
const { speechMethods } = require("./speech");
const { nightRestMethods } = require("./nightrest");
const { townGuardMethods } = require("./townguard");
const { expansionMethods } = require("./expansion");
const { waterMethods } = require("./water");
const { outingMethods } = require("./outings");
const { friendMethods } = require("./friends");
const { choreMethods } = require("./chores");
const { mealMethods } = require("./meals");
const { smeltingMethods } = require("./smelting");
const { furnitureMethods } = require("./furniture");
const { wardrobeMethods } = require("./wardrobe");
const { pantryMethods } = require("./pantry");
const { townAuditMethods } = require("./townaudit");
const { stockKeeperMethods } = require("./stockkeeper");
const { delegateMethods } = require("./delegate");
const { todoStepMethods } = require("./todosteps");
const { TownContext, setGlobalContext, getGlobalContext, getContext } = require("../context");

const methods = {
  ...dialogueMethods,
  ...movementMethods,
  ...activitiesMethods,
  ...actionMethods,
  ...wayfindingMethods,
  ...pathRepairMethods,
  ...stewardshipMethods,
  ...combatMethods,
  ...speechMethods,
  ...nightRestMethods,
  ...townGuardMethods,
  ...townAuditMethods,
  ...stockKeeperMethods,
  ...delegateMethods,
  ...todoStepMethods,
  ...expansionMethods,
  ...waterMethods,
  ...outingMethods,
  ...friendMethods,
  ...choreMethods,
  ...mealMethods,
  ...smeltingMethods,
  ...furnitureMethods,
  ...wardrobeMethods,
  ...pantryMethods,
};

function init(deps) {
  return setGlobalContext(deps);
}

function deps() {
  return getGlobalContext();
}

module.exports = {
  init,
  deps,
  methods,
  EXTRA,
  FACTS,
  YES,
  NO,
  LEDGER,
  dialogueMethods,
  movementMethods,
  activitiesMethods,
  actionMethods,
  getContext,
};
