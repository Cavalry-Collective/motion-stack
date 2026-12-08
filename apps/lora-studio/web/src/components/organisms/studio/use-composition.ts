import { useCallback, useRef, useState } from "react";

import { updatePlanComposition, updatePlanSettings } from "@/services/workflows";
import type { DatasetSize, Plan, PlanAxis } from "@/services/workflows";

import { productImageCount } from "../wizard/plan-model";

type Composition = { kind: "recipe"; focus: number; size: DatasetSize } | { kind: "axes"; axes: PlanAxis[] };

/**
 * Saves the composition while it is being moved (spec US2 scenario 1, FR-010): the
 * Character's focus and size, or another type's selected axis values. One request is in
 * flight at a time, always for the newest value — a drag fires many changes, and each
 * round trip answers the latest rather than every step, so the gallery follows the
 * control and lands where it stopped.
 */
export function useComposition({
  workflowId,
  onPlan,
  onError,
}: {
  workflowId: string;
  onPlan: (plan: Plan) => void;
  onError: (cause: unknown) => void;
}) {
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const wanted = useRef<Composition | null>(null);

  const save = useCallback(
    async (next: Composition) => {
      wanted.current = next;
      if (inFlight.current) return;
      inFlight.current = true;
      setSaving(true);
      try {
        let sent: Composition;
        do {
          sent = wanted.current;
          onPlan(
            sent.kind === "recipe"
              ? await updatePlanComposition(workflowId, { focus: sent.focus, size: sent.size })
              : await updatePlanSettings(workflowId, { axes: sent.axes, image_count: productImageCount(sent.axes) }),
          );
        } while (wanted.current !== sent);
      } catch (cause) {
        onError(cause);
      } finally {
        inFlight.current = false;
        setSaving(false);
      }
    },
    [onError, onPlan, workflowId],
  );

  return {
    saving,
    compose: useCallback((focus: number, size: DatasetSize) => save({ kind: "recipe", focus, size }), [save]),
    saveAxes: useCallback((axes: PlanAxis[]) => save({ kind: "axes", axes }), [save]),
  };
}
