// The RunPod account/endpoint-management port — distinct from RunpodPort
// (./runpod-port.js), which only ever submits and tracks Serverless jobs. This one
// manages an endpoint's workers: how many it may rent, which ones it holds, and its
// queue (Settings → Workers; and the manual "drain, wait,
// restore" playbook in apps/lora-studio/workers/README.md "Deployment pitfalls").
//
// @typedef {Object} EndpointWorker
// @property {string} id
// @property {"running"|"idle"|"initializing"|"throttled"|"unhealthy"} status
// @property {string|null} gpu         RunPod's GPU type id, e.g. "NVIDIA GeForce RTX 4090"
// @property {string|null} dataCenter  e.g. "US-TX-3"
// @property {string|null} startedAt   ISO time the worker came up
// @property {boolean} isStale         running an older endpoint version
//
// @typedef {Object} RunpodAdminPort
// @property {(endpointId: string) => Promise<number>} getWorkersMax
//   The endpoint's current workersMax, to restore after a drain.
// @property {(endpointId: string, workersMax: number) => Promise<void>} setWorkersMax
// @property {(endpointId: string) => Promise<EndpointWorker[]>} listWorkers
// @property {(endpointId: string) => Promise<{ removed: number }>} purgeQueue
//   Drops every job still waiting in the queue; running jobs are untouched.
// @property {() => Promise<{ balance: number, spendPerHour: number }>} getBalance
//   The account's credit in US dollars, and what its running workers cost an hour.
// @property {boolean} canTerminateWorker
//   False until a per-worker terminate is proven on RunPod. Until then an operator stops workers per pool, by draining.

/** RunPod's worker statuses, as this app names them. */
export const WORKER_STATUSES = ["running", "idle", "initializing", "throttled", "unhealthy"];

/** Bounds an operator may set a pool's maximum to from Settings → Workers. */
export const WORKERS_MAX_LIMIT = 10;

/** Whole seconds since the worker came up; null when RunPod gave no start time. */
export function uptimeSeconds(startedAt, now) {
  if (!startedAt) return null;
  const started = Date.parse(startedAt);
  if (Number.isNaN(started)) return null;
  return Math.max(0, Math.floor((now - started) / 1000));
}
