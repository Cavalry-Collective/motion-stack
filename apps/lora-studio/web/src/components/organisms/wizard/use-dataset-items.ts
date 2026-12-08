import { useCallback } from "react";

import { useResource } from "@/lib/use-resource";
import { listItems } from "@/services/dataset";
import type { DatasetItem } from "@/services/dataset";
import { listJobs } from "@/services/jobs";
import type { Job } from "@/services/jobs";

import { isAnyItemGenerating } from "./dataset-model";

/**
 * The dataset's live view for Review, Upload and Captions: the items plus the jobs
 * that explain the ones still working. Polling, not websockets
 * (specs/003-wrapper-ui/spec.md "Out of scope") — and only while something is
 * actually in flight, so an idle dataset costs one request per visit.
 */
export const DATASET_POLL_INTERVAL_MS = 3_000;

export type DatasetItemsState = {
  status: "loading" | "error" | "ready";
  items: DatasetItem[];
  /** What the workflow holds in total — `items` is capped at one (200-row) page. */
  totalRecords: number;
  jobs: Job[];
  error: unknown;
  /** The items are the stored copy from the last visit, not yet refreshed (lib/use-resource.ts). */
  isStale: boolean;
  reload: () => void;
};

export function useDatasetItems(
  workflowId: string,
  /** Keeps the loop alive for work the items themselves don't show — a caption job. */
  { pollWhile = false }: { pollWhile?: boolean } = {},
): DatasetItemsState {
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [itemList, jobList] = await Promise.all([
        listItems(workflowId, { signal }),
        listJobs(workflowId, { signal }),
      ]);
      // The flag rides on the snapshot: flipping it re-fetches (new `load`
      // identity), and the poll predicate reads the value current at fetch time.
      return { itemList, jobList, keepPolling: pollWhile };
    },
    [workflowId, pollWhile],
  );

  // `pollWhile` is left out of the key: it decides only whether to ask again, and the
  // stored copy is never used for that decision, since polling follows a fresh answer.
  const { status, data, error, isStale, reload } = useResource(load, {
    pollMs: DATASET_POLL_INTERVAL_MS,
    pollWhile: (snapshot) => isAnyItemGenerating(snapshot.itemList.data) || snapshot.keepPolling,
    cacheKey: `dataset-items:${workflowId}`,
  });

  return {
    status,
    items: data?.itemList.data ?? [],
    totalRecords: data?.itemList.totalRecords ?? 0,
    jobs: data?.jobList ?? [],
    error,
    isStale,
    reload,
  };
}
