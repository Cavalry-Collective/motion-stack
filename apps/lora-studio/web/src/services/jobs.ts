import { z } from "zod";

import { apiRequest } from "./http";

/**
 * Mirrors GET /workflows/:id/jobs (apps/lora-studio/api/src/modules/jobs/service/list-jobs.js).
 * Only the fields a screen renders are declared — zod strips the rest. The per-job
 * callback secrets and the submitted payload are not among them: the backend's view
 * drops those before they reach the wire.
 */

export const JOB_STATUSES = ["queued", "running", "succeeded", "failed", "terminated"] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

/**
 * Two shapes share this column: a worker's own callback (`{phase, step, total}` —
 * apps/lora-studio/workers/common/lorastudio_common/progress.py) and the backend-executed caption job's
 * chunk counter (`{completed, total}` — run-captions-job.js).
 */
const jobProgressSchema = z
  .object({
    phase: z.string().optional(),
    step: z.number().nullable().optional(),
    completed: z.number().nullable().optional(),
    total: z.number().nullable().optional(),
  })
  .passthrough();

export const jobSchema = z.object({
  id: z.string(),
  type: z.string(),
  subjectId: z.string().nullable(),
  runpodRequestId: z.string().nullable(),
  status: z.enum(JOB_STATUSES),
  progress: jobProgressSchema.nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
  queueAgeMs: z.number().nullable().optional(),
  queueState: z.string().optional(),
  queueObservations: z.number().optional(),
  progressLabel: z.string().optional(),
  updatedAt: z.string(),
});

export type Job = z.infer<typeof jobSchema>;

const jobListSchema = z.object({
  data: z.array(jobSchema),
  page: z.number().int(),
  recordsPerPage: z.number().int(),
  totalRecords: z.number().int(),
});

/** Newest first (jobs.repo.js `listByWorkflow` orders by created_at DESC). */
export function listJobs(
  workflowId: string,
  options: { status?: JobStatus; signal?: AbortSignal } = {},
): Promise<Job[]> {
  const query = new URLSearchParams({ recordsPerPage: "200" });
  if (options.status) query.set("status", options.status);

  return apiRequest(`/workflows/${encodeURIComponent(workflowId)}/jobs?${query}`, {
    schema: jobListSchema,
    signal: options.signal,
  }).then((list) => list.data);
}

/**
 * One row per in-flight job across every workflow — what the topbar's menu lists so each
 * job can be stopped on its own. Deliberately not the per-workflow counts the workflows
 * list carries: those cannot say which of two jobs to terminate.
 */
const jobInFlightSchema = z.object({
  id: z.string(),
  type: z.string(),
  workflowId: z.string(),
  workflowName: z.string(),
  currentStep: z.string(),
  status: z.enum(JOB_STATUSES),
  progress: jobProgressSchema.nullable(),
  createdAt: z.string(),
  /**
   * Who is running it — "runpod", the planner provider, or a publish destination.
   * Optional as well as nullable: the two apps deploy separately, so a frontend can be
   * live against a backend that predates the field, and a required key would fail the
   * whole list and blank the topbar.
   */
  provider: z.string().nullable().optional(),
  /** Why it failed, as the provider reported it. Only a failed job carries one. */
  error: z.string().nullable().optional(),
  /**
   * Whether the backend can start this failure's work again — decided there, by the kind
   * of job it is, so the menu never offers a button that the API would refuse.
   */
  rerunnable: z.boolean().optional(),
  // The queue evidence list-jobs-in-flight attaches (queue-diagnostics.js) — declared
  // here or zod strips it, and the menu's recovery action never sees a stuck job.
  queueAgeMs: z.number().nullable().optional(),
  queueState: z.string().optional(),
  queueObservations: z.number().optional(),
});

export type JobInFlight = z.infer<typeof jobInFlightSchema>;

const jobsInFlightSchema = z.object({ data: z.array(jobInFlightSchema) });

export function listJobsInFlight(options: { signal?: AbortSignal } = {}): Promise<JobInFlight[]> {
  return apiRequest("/jobs", { schema: jobsInFlightSchema, signal: options.signal }).then(
    (response) => response.data,
  );
}

/** Stop one job, leaving its siblings running. */
export function terminateJob(jobId: string): Promise<void> {
  return apiRequest(`/jobs/${encodeURIComponent(jobId)}/terminate`, { method: "POST" }).then(
    () => undefined,
  );
}

/** Start a failed job's work again. The backend dispatches by kind and dismisses the failure. */
export function rerunJob(jobId: string): Promise<void> {
  return apiRequest(`/jobs/${encodeURIComponent(jobId)}/rerun`, { method: "POST" }).then(
    () => undefined,
  );
}

/** Take a failure off the menu without starting it again. */
export function dismissJob(jobId: string): Promise<void> {
  return apiRequest(`/jobs/${encodeURIComponent(jobId)}/dismiss`, { method: "POST" }).then(
    () => undefined,
  );
}
