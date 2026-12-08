import type { DatasetItem } from "@/services/dataset";
import type { CaptionScope } from "@/services/dataset";
import type { Job } from "@/services/jobs";

/**
 * The Review / Upload / Captions screens' pure rules. Counting, candidate selection
 * and progress projection live here so the polling components stay presentational.
 */

export type ItemCounts = {
  total: number;
  generating: number;
  generated: number;
  failed: number;
  captioned: number;
  missingCaption: number;
};

export function countItems(items: DatasetItem[]): ItemCounts {
  return items.reduce<ItemCounts>(
    (counts, item) => {
      const waiting = item.status === "generating" || item.status === "pending";
      const done = item.status === "generated";
      // Caption stats only cover finished images — a tile still generating is not
      // "missing a caption", it just is not captionable yet (Review summary was
      // reading as 24 generating + 24 missing for the same rows).
      const captioned = done && hasCaption(item);
      const missingCaption = done && !hasCaption(item);

      return {
        total: counts.total + 1,
        generating: counts.generating + (waiting ? 1 : 0),
        generated: counts.generated + (done ? 1 : 0),
        failed: counts.failed + (item.status === "failed" ? 1 : 0),
        captioned: counts.captioned + (captioned ? 1 : 0),
        missingCaption: counts.missingCaption + (missingCaption ? 1 : 0),
      };
    },
    { total: 0, generating: 0, generated: 0, failed: 0, captioned: 0, missingCaption: 0 },
  );
}

export function hasCaption(item: DatasetItem): boolean {
  return Boolean(item.caption && item.caption.trim() !== "");
}

/** True while any item is still waiting on a generation job — the polling condition. */
export function isAnyItemGenerating(items: DatasetItem[]): boolean {
  return items.some((item) => item.status === "generating" || item.status === "pending");
}

/**
 * Which items a caption job with these options will (re)write — the same rule the
 * backend applies when it picks candidates (run-captions-job.js `selectCandidates`),
 * mirrored so the grid can show the right tiles as "captioning" while the job runs.
 */
export function isCaptionCandidate(
  item: DatasetItem,
  { scope, overwriteEdited }: { scope: CaptionScope; overwriteEdited: boolean },
): boolean {
  if (!item.currentVersionId) return false;
  if (scope === "missing" && hasCaption(item)) return false;
  if (item.captionEdited && !overwriteEdited) return false;
  return true;
}

/**
 * A job's completion as a percentage, or null when the worker hasn't reported yet.
 * Two shapes reach this: the worker's step/total callback and the caption job's
 * completed/total chunk counter (services/jobs.ts).
 */
export function jobPercent(job: Pick<Job, "progress">): number | null {
  const progress = job.progress;
  if (!progress?.total) return null;

  const done = progress.completed ?? progress.step;
  if (done === null || done === undefined) return null;

  return Math.min(100, Math.round((done / progress.total) * 100));
}

const NON_TERMINAL_JOB_STATUSES = ["queued", "running"];

/**
 * Percent per dataset item, from the jobs still in flight. The list is newest-first,
 * so the first open job for an item is its current one — an item regenerated twice
 * never reads its previous attempt's bar.
 */
export function itemProgressPercent(jobs: Job[]): Map<string, number | null> {
  const byItem = new Map<string, number | null>();

  for (const job of jobs) {
    if (job.type !== "dataset_item" || !job.subjectId) continue;
    if (!NON_TERMINAL_JOB_STATUSES.includes(job.status)) continue;
    if (byItem.has(job.subjectId)) continue;
    byItem.set(job.subjectId, jobPercent(job));
  }

  return byItem;
}

/** The caption job the Captions screen draws its bar from, or null when none is running. */
export function runningCaptionJob(jobs: Job[]): Job | null {
  return (
    jobs.find((job) => job.type === "caption" && NON_TERMINAL_JOB_STATUSES.includes(job.status)) ??
    null
  );
}

/**
 * Versions arrive newest-first (item-versions.repo.js), and a version's number is its
 * position in the item's history — so v1 is the last row, not the first.
 */
export function versionNumber(index: number, total: number): number {
  return total - index;
}
