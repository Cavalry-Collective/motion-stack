import { badRequest, notFound } from "../../../shared/utils/errors.js";

/**
 * POST /items/:id/regenerate {instruction?, advanced?} — re-runs one dataset item through
 * the same qwen-image-edit contract. The result arrives as a *new* version on the webhook
 * (../../jobs/service/handle-runpod-webhook.js); nothing is overwritten, so Review's
 * history and revert keep working (specs/002-wrapper-api/spec.md "Expand & review").
 *
 * If the item already has a non-terminal job (queued/running), that job is cancelled first
 * so an edited instruction can requeue without "already generating" conflicts.
 */
export function makeRegenerateItem({
  workflowsRepo,
  datasetItemsRepo,
  itemVersionsRepo,
  referencesRepo,
  submitItemGeneration,
  jobsRepo,
  runpodCancelPort,
}) {
  return async function regenerateItem(itemId, { instruction, refinement, advanced } = {}) {
    const item = await datasetItemsRepo.findById(itemId);
    if (!item) throw notFound("ITEM_NOT_FOUND", "That dataset item was not found.");

    const workflow = await workflowsRepo.findById(item.workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    const nextInstruction = instruction ?? item.instruction;
    if (!nextInstruction) {
      throw badRequest(
        "INSTRUCTION_REQUIRED",
        "This item has no instruction yet — provide one to regenerate it.",
      );
    }

    // Cancel any in-flight job for this item so we can requeue with the new instruction.
    if (jobsRepo && (item.status === "generating" || item.status === "pending")) {
      const pending = await jobsRepo.listNonTerminalByWorkflow(item.workflowId);
      for (const job of pending) {
        if (job.type !== "dataset_item" || job.subjectId !== itemId) continue;
        if (runpodCancelPort) await runpodCancelPort.cancel(job).catch(() => null);
        await jobsRepo.update(job.id, { status: "terminated" });
      }
    }

    // A Review regeneration is a refinement of what the operator is looking at, not a
    // restart from the original plan reference. This keeps one-image tweaks isolated
    // while history/revert still retain every prior version.
    //
    // An item that never produced an image has nothing to refine, so it falls back to the
    // plan reference it was expanded from. Without that fallback a failed slot could never
    // be retried at all — and Review's "Regenerate failed" acts on exactly those items.
    const versions = await itemVersionsRepo.listByItem(itemId);
    const currentLocator = versions.find((v) => v.id === item.currentVersionId)?.pathname;
    const sourceLocator =
      currentLocator ??
      (item.sourceReferenceId
        ? (await referencesRepo.findById(item.sourceReferenceId))?.pathname
        : null);
    if (!sourceLocator) {
      throw badRequest("ITEM_SOURCE_MISSING", "This item has no source image to edit.");
    }
    if (refinement && !currentLocator) {
      throw badRequest("ITEM_NOTHING_TO_REFINE", "This image has not been generated yet, so there is nothing to refine.");
    }

    const regenerating = await datasetItemsRepo.update(itemId, {
      instruction: refinement ? item.instruction : nextInstruction,
      status: "generating",
      clearError: true,
    });

    await submitItemGeneration({
      workflowId: item.workflowId,
      item: regenerating,
      sourceLocator,
      instruction: refinement ?? nextInstruction,
      versionNumber: versions.length + 1,
      advanced,
    });

    return regenerating;
  };
}
