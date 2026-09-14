// TownContext: explicit dependency container for all shared town services, registries, and configuration.
// Replaces the legacy global mutable `D` variable with an explicit, testable, mockable context object.

class TownContext {
  constructor(initial = {}) {
    this._registered = new Set();
    if (initial) {
      for (const [k, v] of Object.entries(initial)) {
        this[k] = v;
        this._registered.add(k);
      }
    }
  }

  register(name, service) {
    this[name] = service;
    this._registered.add(name);
    return service;
  }

  get(name) {
    return this[name];
  }

  has(name) {
    return this[name] !== undefined;
  }

  all() {
    const res = {};
    for (const k of this._registered) {
      res[k] = this[k];
    }
    return res;
  }
}

let globalContext = null;

function setGlobalContext(ctx) {
  globalContext = ctx instanceof TownContext ? ctx : new TownContext(ctx);
  return globalContext;
}

function getGlobalContext() {
  return globalContext;
}

// Resolves context from an instance first (this.ctx), falling back to globalContext.
function getContext(instance) {
  return instance?.ctx || globalContext;
}

module.exports = {
  TownContext,
  setGlobalContext,
  getGlobalContext,
  getContext,
};
