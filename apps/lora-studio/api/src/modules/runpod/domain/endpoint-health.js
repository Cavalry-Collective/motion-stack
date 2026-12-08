import { countLiveWorkers } from "./runpod-port.js";

/**
 * What an endpoint's worker counts say about its ability to pick work up right now.
 * RunPod has no "cold" or "warm" flag of its own — those are read off the worker
 * states, so this returns the state it derived *and* the counts it derived it from
 * (../service/list-endpoint-health.js), and an operator can disagree with the label
 * while still seeing the numbers.
 *
 * @param {{ jobs?: Record<string, number>, workers?: Record<string, number> } | null | undefined} health
 * @param {{ workersMax?: number | null }} [limits]
 * @returns {"disabled"|"unreadable"|"no_workers"|"stalled"|"cold"|"working"|"warm"|"starting"|"throttled"}
 */
export function classifyEndpointHealth(health, { workersMax = null } = {}) {
  // A pool whose worker limit is 0 can never rent a worker, so RunPod refuses its jobs.
  // It looks like "cold" in the worker counts and is not: waiting will not help.
  if (workersMax === 0) return "disabled";

  const workers = health?.workers;
  const live = countLiveWorkers(health);
  if (!workers || live === null) return "unreadable";

  const inQueue = health?.jobs?.inQueue ?? 0;

  // Work waiting with nothing alive to take it: RunPod has rented no worker at all.
  // Restarting the workers cannot fix this — there is nothing to restart — so it is
  // named apart from the wedge below, which the same two words used to cover.
  if (live === 0) return inQueue > 0 ? "no_workers" : "cold";

  if (workers.running > 0) return "working";

  // Workers that could take a job right now. Throttled and initializing ones deliberately
  // do not count: neither is refusing work, so neither is evidence of the wedge below.
  const availableNow = Math.max(workers.ready || 0, workers.idle || 0);

  // Workers available, none running, and a queue waiting: the wedge from
  // apps/lora-studio/workers/README.md "Resumed workers are poison" — slots that hold the endpoint open
  // and never take a job. This used to read as "warm", which is why an operator asking
  // "it says workers are up, so why is nothing starting?" got no answer from the screen
  // (vstack review comments cww0h0m, ctxrmg8). Restarting the workers is the remedy.
  if (availableNow > 0 && inQueue > 0) return "stalled";

  if (availableNow > 0) return "warm";
  if (workers.initializing > 0) return "starting";
  // Every live worker is throttled: RunPod has the slots but no GPU capacity to run
  // them, which looks identical to "cold" in a bare worker total and is not.
  return "throttled";
}
