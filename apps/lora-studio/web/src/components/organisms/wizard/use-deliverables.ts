import { useCallback } from "react";

import { useResource } from "@/lib/use-resource";
import { listPreviews } from "@/services/preview";
import { getDeliverables } from "@/services/publishing";
import type { PreviewBatch } from "@/services/preview";
import type { Deliverables } from "@/services/publishing";

import { listingExamples } from "./preview-model";

export type { ExampleImage } from "./preview-model";
import type { ExampleImage } from "./preview-model";

export type DeliverablesState = {
  status: "loading" | "error" | "ready";
  deliverables: Deliverables | null;
  examples: ExampleImage[];
  /** Every render batch, for picking the listing's images. */
  batches: PreviewBatch[];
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
      const examples = listingExamples(batches);
      return { deliverables, examples, batches };
    },
    [workflowId],
  );

  const { status, data, error, reload } = useResource(load, { cacheKey: `deliverables:${workflowId}` });

  return {
    status,
    deliverables: data?.deliverables ?? null,
    examples: data?.examples ?? [],
    batches: data?.batches ?? [],
    error,
    reload,
  };
}
