import { useCallback } from "react";

import { useResource } from "@/lib/use-resource";
import { listTargets } from "@/services/training";
import type { TrainingTarget } from "@/services/training";

/**
 * The plain training-target list, with no checkpoint catalog attached — what the
 * Runs and Preview sub-steps need to label a run or a chip by its target
 * (checkpoint display, family), as opposed to ./use-targets.ts, which the Targets
 * screen itself uses and which also carries the catalog its "add a target" select
 * reads from.
 */
export type TrainingTargetsState = {
  status: "loading" | "error" | "ready";
  targets: TrainingTarget[];
  error: unknown;
  reload: () => void;
};

export function useTrainingTargets(workflowId: string): TrainingTargetsState {
  const load = useCallback(
    (signal: AbortSignal) => listTargets(workflowId, { signal }),
    [workflowId],
  );

  const { status, data, error, reload } = useResource(load);

  return { status, targets: data ?? [], error, reload };
}
