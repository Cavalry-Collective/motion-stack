import { useCallback } from "react";

import { useResource } from "@/lib/use-resource";
import { listCheckpoints, listTargets } from "@/services/training";
import type { CheckpointsCatalog, TrainingTarget } from "@/services/training";

/**
 * The Targets screen's data: the training targets already on the workflow, plus the
 * checkpoint catalog its "add a target" select and per-family Advanced defaults read
 * from (design/wizard-targets.html). No polling — target rows change only on a
 * direct mutation, never in the background.
 */
export type TargetsState = {
  status: "loading" | "error" | "ready";
  targets: TrainingTarget[];
  catalog: CheckpointsCatalog | null;
  error: unknown;
  /** The targets are the stored copy from the last visit, not yet refreshed (lib/use-resource.ts). */
  isStale: boolean;
  reload: () => void;
};

export function useTargets(workflowId: string): TargetsState {
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [targets, catalog] = await Promise.all([
        listTargets(workflowId, { signal }),
        listCheckpoints(),
      ]);
      return { targets, catalog };
    },
    [workflowId],
  );

  const { status, data, error, isStale, reload } = useResource(load, { cacheKey: `targets:${workflowId}` });

  return {
    status,
    targets: data?.targets ?? [],
    catalog: data?.catalog ?? null,
    error,
    isStale,
    reload,
  };
}
