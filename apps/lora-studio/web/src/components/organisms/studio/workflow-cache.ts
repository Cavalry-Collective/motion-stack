import { readCached, writeCached } from "@/lib/resource-cache";
import { getWorkflow } from "@/services/workflows";

/** Where a LoRA's last loaded detail is stored (lib/resource-cache.ts). */
export function workflowCacheKey(workflowId: string): string {
  return `workflow:${workflowId}`;
}

const warming = new Set<string>();

/**
 * Loads a LoRA the creator is about to open, so the studio draws it at once instead of
 * a skeleton. Only for a LoRA with nothing stored: one already stored draws at once
 * anyway, and the studio refreshes it on open. A failure is ignored, because the studio
 * makes its own request and reports its own error.
 */
export function warmWorkflow(workflowId: string): void {
  if (warming.has(workflowId) || readCached(workflowCacheKey(workflowId)) !== undefined) return;
  warming.add(workflowId);
  getWorkflow(workflowId)
    .then((workflow) => writeCached(workflowCacheKey(workflowId), workflow))
    .catch(() => {})
    .finally(() => warming.delete(workflowId));
}
