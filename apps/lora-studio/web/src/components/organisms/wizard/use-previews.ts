import { useCallback } from "react";

import { useResource } from "@/lib/use-resource";
import { listPreviews } from "@/services/preview";
import type { PreviewBatch } from "@/services/preview";

import { isAnyBatchGenerating } from "./preview-model";

/** Same cadence as the dataset's and the runs' own polls. */
export const PREVIEWS_POLL_INTERVAL_MS = 3_000;

export type PreviewsState = {
  status: "loading" | "error" | "ready";
  batches: PreviewBatch[];
  error: unknown;
  reload: () => void;
};

/** Polls only while at least one batch is still queued or running. */
export function usePreviews(workflowId: string): PreviewsState {
  const load = useCallback(
    (signal: AbortSignal) => listPreviews(workflowId, { signal }),
    [workflowId],
  );

  const { status, data, error, reload } = useResource(load, {
    pollMs: PREVIEWS_POLL_INTERVAL_MS,
    pollWhile: isAnyBatchGenerating,
    cacheKey: `previews:${workflowId}`,
  });

  return { status, batches: data ?? [], error, reload };
}
