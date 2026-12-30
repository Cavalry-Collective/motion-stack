import type { MessageKey } from "@/i18n";
import type { JobInFlight } from "@/services/jobs";

import { isWorkPhase } from "../studio/train-stage-model";
import { jobPercent } from "../wizard/dataset-model";

/** What a job is doing, in Home's Activity column (design/studio-redesign.html → Home). */
const RUNNING_KEY: Record<string, MessageKey> = {
  dataset_batch: "home.running_dataset_batch",
  dataset_item: "home.running_dataset_item",
  caption: "home.running_caption",
  train: "home.running_train",
  preview: "home.running_preview",
  plan: "home.running_plan",
  publish: "home.running_publish",
  reference_edit: "home.running_reference_edit",
};

/** What failed, as a noun for "… failed". */
const FAILED_KEY: Record<string, MessageKey> = {
  dataset_batch: "home.failed_dataset_batch",
  dataset_item: "home.failed_dataset_item",
  caption: "home.failed_caption",
  train: "home.failed_train",
  preview: "home.failed_preview",
  plan: "home.failed_plan",
  publish: "home.failed_publish",
  reference_edit: "home.failed_reference_edit",
};

/** Below this, an extrapolated time left is mostly noise (data-model.md "Time left"). */
const MIN_PCT_FOR_TIME_LEFT = 5;

export type Activity =
  | { kind: "running"; job: JobInFlight; label: MessageKey; pct: number | null; minutesLeft: number | null }
  | { kind: "failed"; job: JobInFlight; label: MessageKey };

export function runningLabel(type: string): MessageKey {
  return RUNNING_KEY[type] ?? "home.running_other";
}

export function failedLabel(type: string): MessageKey {
  return FAILED_KEY[type] ?? "home.failed_other";
}

/**
 * Minutes left from elapsed time and percent complete: elapsed × (100 − pct) / pct.
 * Null until the job is past 5%, so an early guess is never shown (research R8).
 */
export function minutesLeft(createdAt: string, pct: number | null, now: number): number | null {
  if (pct === null || pct <= MIN_PCT_FOR_TIME_LEFT || pct >= 100) return null;
  const elapsedMinutes = (now - Date.parse(createdAt)) / 60_000;
  return Math.max(1, Math.round((elapsedMinutes * (100 - pct)) / pct));
}

/**
 * How far a job in flight has got, and the time it has left: both null until known. Home's
 * Activity column and the jobs menu read the same figures.
 */
export function runningProgress(job: JobInFlight, now: number): { pct: number | null; minutesLeft: number | null } {
  // A phase's own steps are not the job's progress (train-stage-model.ts `isWorkPhase`).
  const pct = job.status === "running" && isWorkPhase(job.progress?.phase) ? jobPercent(job) : null;
  return { pct, minutesLeft: minutesLeft(job.createdAt, pct, now) };
}

/**
 * Each LoRA's activity from `GET /jobs` (running jobs and failures nobody has
 * dismissed), newest first. A LoRA with work running shows that work; one
 * with only a failure shows the failure; one with neither has no entry and an empty
 * cell. Finished jobs never reach this list.
 */
export function activityByWorkflow(jobs: JobInFlight[], now: number): Map<string, Activity> {
  const newestFirst = [...jobs].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const activity = new Map<string, Activity>();
  for (const job of newestFirst) {
    if (job.status === "queued" || job.status === "running") {
      if (activity.get(job.workflowId)?.kind === "running") continue;
      activity.set(job.workflowId, { kind: "running", job, label: runningLabel(job.type), ...runningProgress(job, now) });
    } else if (job.status === "failed" && !activity.has(job.workflowId)) {
      activity.set(job.workflowId, { kind: "failed", job, label: failedLabel(job.type) });
    }
  }
  return activity;
}
