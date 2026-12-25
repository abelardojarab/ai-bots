// Who does which job: the best assignment of all, not the first that fits.
// An exact solution of the assignment problem for a few workers.

// Returns the worker (index) of each job, or null for a job that nobody can
// do: a worker gets one at most, so the last jobs are left over. The sum of
// costs[job][worker], finite numbers, is the lowest there is; when two ways
// cost the same, the lower worker comes first. For up to 15 workers or so:
// the time doubles with each.
function assign(costs) {
  const workers = costs[0]?.length ?? 0;
  const count = Math.min(costs.length, workers);
  const known = new Map();
  // the best way to do the jobs from job on without the workers in taken
  const best = (job, taken) => {
    if (job === count) return { cost: 0, who: [] };
    let found = known.get(taken);
    if (found) return found;
    for (let worker = 0; worker < workers; worker++) {
      if (taken & (1 << worker)) continue;
      const rest = best(job + 1, taken | (1 << worker));
      const cost = costs[job][worker] + rest.cost;
      if (!found || cost < found.cost) {
        found = { cost, who: [worker, ...rest.who] };
      }
    }
    known.set(taken, found);
    return found;
  };
  const { who } = best(0, 0);
  return costs.map((row, job) => who[job] ?? null);
}

module.exports = { assign };
