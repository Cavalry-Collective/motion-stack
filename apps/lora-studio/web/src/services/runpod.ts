import { z } from "zod";

import type { EndpointName } from "./settings";
import { WRITE_TIMEOUT_MS, apiRequest } from "./http";

const workerHealthSchema = z
  .object({ jobs: z.object({ inQueue: z.number() }).partial(), workers: z.record(z.string(), z.number()) })
  .partial()
  .nullable();

const cycleResultSchema = z.object({
  endpointId: z.string(),
  workersMaxRestored: z.number(),
  drainConfirmed: z.boolean(),
  healthBefore: workerHealthSchema,
  healthAfter: workerHealthSchema,
});

export type WorkerCycleResult = z.infer<typeof cycleResultSchema>;

/**
 * POST /internal/v1/runpod/:kind/reset-workers — the manual drain/restore playbook
 * (apps/lora-studio/workers/README.md "Deployment pitfalls") as one click: zeroes the endpoint's
 * worker count, waits briefly to confirm it actually emptied, then restores it. Only
 * qwen_edit, lora_train, and preview are the valid kinds, which is
 * not a job kind a request is ever submitted to directly (SettingsForm.tsx never
 * renders the button for one).
 */
export function resetEndpointWorkers(kind: EndpointName): Promise<WorkerCycleResult> {
  return apiRequest(`/runpod/${encodeURIComponent(kind)}/reset-workers`, {
    method: "POST",
    schema: cycleResultSchema,
  });
}

const readinessSchema = z.object({ state: z.enum(["ready", "waiting_for_capacity", "recovery_needed", "unavailable", "unsupported"]), reason: z.string(), endpointId: z.string().optional(), checkedAt: z.string() });
export type Readiness = z.infer<typeof readinessSchema>;
export function checkReadiness(kind: EndpointName): Promise<Readiness> {
  return apiRequest(`/runpod/${encodeURIComponent(kind)}/readiness`, { method: "POST", schema: readinessSchema });
}

export const WORKER_STATUSES = ["running", "idle", "initializing", "throttled", "unhealthy"] as const;

export type WorkerStatus = (typeof WORKER_STATUSES)[number];

/** The most a pool's maximum may be set to (runpod-admin-port.js WORKERS_MAX_LIMIT). */
export const WORKERS_MAX_LIMIT = 10;

const workerSchema = z.object({
  id: z.string(),
  status: z.enum(WORKER_STATUSES),
  gpu: z.string().nullable(),
  dataCenter: z.string().nullable(),
  uptimeSeconds: z.number().nullable(),
  isStale: z.boolean(),
  job: z
    .object({ id: z.string(), type: z.string(), workflowId: z.string(), workflowName: z.string() })
    .nullable(),
});

export type Worker = z.infer<typeof workerSchema>;

const workerPoolSchema = z.object({
  kind: z.string(),
  endpointId: z.string(),
  workersMax: z.number(),
  queue: z.object({ inQueue: z.number(), inProgress: z.number() }).nullable(),
  canTerminateWorker: z.boolean(),
  workers: z.array(workerSchema),
});

export type WorkerPool = z.infer<typeof workerPoolSchema>;

/** GET /runpod/:kind/workers — every worker RunPod holds for the kind's endpoint. */
export function listWorkers(kind: EndpointName, options: { signal?: AbortSignal } = {}): Promise<WorkerPool> {
  return apiRequest(`/runpod/${encodeURIComponent(kind)}/workers`, {
    schema: z.object({ data: workerPoolSchema }),
    signal: options.signal,
    // The backend waits up to 15 s on RunPod itself, so the read deadline would cut
    // off an answer that is still coming.
    timeoutMs: WRITE_TIMEOUT_MS,
  }).then((response) => response.data);
}

/** POST /runpod/:kind/purge-queue — drops the jobs still waiting; running ones go on. */
export function purgeQueue(kind: EndpointName): Promise<{ removed: number }> {
  return apiRequest(`/runpod/${encodeURIComponent(kind)}/purge-queue`, {
    method: "POST",
    schema: z.object({ data: z.object({ removed: z.number() }) }),
  }).then((response) => response.data);
}

/** PATCH /runpod/:kind — how many workers the pool may rent at once. */
export function setWorkersMax(kind: EndpointName, workersMax: number): Promise<{ workersMax: number }> {
  return apiRequest(`/runpod/${encodeURIComponent(kind)}`, {
    method: "PATCH",
    body: { workers_max: workersMax },
    schema: z.object({ data: z.object({ workersMax: z.number() }) }),
  }).then((response) => response.data);
}

/**
 * POST /runpod/:kind/workers/:workerId/terminate — only offered when the pool reports
 * `canTerminateWorker`; otherwise the backend answers 409 WORKER_TERMINATE_UNSUPPORTED.
 */
export function terminateWorker(kind: EndpointName, workerId: string): Promise<void> {
  return apiRequest(`/runpod/${encodeURIComponent(kind)}/workers/${encodeURIComponent(workerId)}/terminate`, {
    method: "POST",
  }).then(() => undefined);
}

const balanceSchema = z.object({ balance: z.number(), spendPerHour: z.number() });

export type RunpodBalance = z.infer<typeof balanceSchema>;

/** GET /runpod/balance — the RunPod account's credit in US dollars, and its spend per hour. */
export function getRunpodBalance(options: { signal?: AbortSignal } = {}): Promise<RunpodBalance> {
  return apiRequest("/runpod/balance", {
    schema: z.object({ data: balanceSchema }),
    signal: options.signal,
    // The backend waits up to 15 s on RunPod itself.
    timeoutMs: WRITE_TIMEOUT_MS,
  }).then((response) => response.data);
}
