import { useCallback } from "react";

import { useResource } from "@/lib/use-resource";
import { listPreviews } from "@/services/preview";
import { getDeliverables } from "@/services/publishing";
import type { Deliverables } from "@/services/publishing";

/** One example image the Listing card can offer — a succeeded preview render, the
 * prompt that made it, and which target (LoRA) it came from. */
export type ExampleImage = { key: string; url: string; prompt: string; targetId: string };

export type DeliverablesState = {
  status: "loading" | "error" | "ready";
  deliverables: Deliverables | null;
  examples: ExampleImage[];
  error: unknown;
  reload: () => void;
};

/**
 * The Deliver screen's data: the read-only deliverables view, plus every succeeded
 * preview render flattened into candidate "example images" for the listing
 * (design/wizard-deliver.html "Example images" — the API has no separate gallery for
 * this, so Preview's own output doubles as the source).
 */
export function useDeliverables(workflowId: string): DeliverablesState {
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [deliverables, batches] = await Promise.all([
        getDeliverables(workflowId, { signal }),
        listPreviews(workflowId, { signal }),
      ]);
      const examples = batches.flatMap((batch) =>
        (batch.results?.renders ?? []).map((render, index) => ({
          key: `${batch.id}-${index}`,
          url: render.url,
          prompt: batch.request.renders[index]?.prompt ?? "",
          targetId: batch.targetId,
        })),
      );
      return { deliverables, examples };
    },
    [workflowId],
  );

  const { status, data, error, reload } = useResource(load, { cacheKey: `deliverables:${workflowId}` });

  return {
    status,
    deliverables: data?.deliverables ?? null,
    examples: data?.examples ?? [],
    error,
    reload,
  };
}
