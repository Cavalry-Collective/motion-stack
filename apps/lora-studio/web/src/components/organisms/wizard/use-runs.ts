import { useCallback } from "react";

import { useResource } from "@/lib/use-resource";
import { listRuns } from "@/services/training";
import type { Run } from "@/services/training";

import { isAnyRunNonTerminal } from "./training-model";

/** Same cadence as the dataset's own poll (./use-dataset-items.ts). */
export const RUNS_POLL_INTERVAL_MS = 3_000;

export type RunsState = {
  status: "loading" | "error" | "ready";
  runs: Run[];
  error: unknown;
  reload: () => void;
};

/**
 * The Runs sub-step's live view: polls only while at least one run is still queued or
 * running, so a workflow with nothing in flight costs one request per visit.
 */
export function useRuns(workflowId: string): RunsState {
  const load = useCallback(
    (signal: AbortSignal) => listRuns(workflowId, { signal }),
    [workflowId],
  );

  const { status, data, error, reload } = useResource(load, {
    pollMs: RUNS_POLL_INTERVAL_MS,
    pollWhile: isAnyRunNonTerminal,
    cacheKey: `runs:${workflowId}`,
  });

  return { status, runs: data ?? [], error, reload };
}
