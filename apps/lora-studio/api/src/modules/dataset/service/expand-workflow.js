import { badGateway, badRequest, conflict, notFound } from "../../../shared/utils/errors.js";
import { buildPathname } from "../../storage/domain/storage-port.js";
import { intendedLimit } from "../../runpod/domain/pool.js";
import { dressedInstruction, referenceClothingInstruction } from "../../workflows/domain/clothing.js";
import { dealAcrossWorkers } from "../domain/qwen-edit-job.js";

/**
 * POST /workflows/:id/expand — turns an approved plan into the dataset: one dataset_item
 * per slot, each with its own qwen-image-edit job (specs/002-wrapper-api/spec.md
 * "Expand & review").
 *
 * Reference-aware plans carry an explicit source reference per slot. Older plans without
 * provenance retain the historical round-robin fallback for backwards compatibility.
 */
/** The unedited reference expand adds when no slot reuses one. Not a plan slot. */
const REFERENCE_SLOT_ID = "R01";
const REFERENCE_LABEL = "reference photo";

export function makeExpandWorkflow({
  workflowsRepo,
  plansRepo,
  referencesRepo,
  datasetItemsRepo,
  itemVersionsRepo,
  storagePort,
  runpodEndpoints,
  ensurePool,
  settingsRepo,
  submitDatasetBatch,
}) {
  /** Copies a reference into the dataset unedited, as the item's only version. */
  async function storeUnedited(item, reference) {
    const source = await storagePort.read(reference.pathname);
    if (!source) {
      throw badGateway("REFERENCE_SOURCE_MISSING", `Reference ${reference.position} could not be read.`);
    }
    const extension = source.contentType.split("/")[1] ?? "png";
    const stored = await storagePort.put({
      pathname: buildPathname({
        workflowId: item.workflowId,
        kind: "items",
        filename: `slot-${item.slotId}-reference.${extension}`,
      }),
      buffer: source.buffer,
      contentType: source.contentType,
    });
    const version = await itemVersionsRepo.insert({
      itemId: item.id,
      pathname: stored.locator,
      params: { operation: "reuse", source_reference_id: reference.id },
    });
    return datasetItemsRepo.update(item.id, { status: "generated", currentVersionId: version.id });
  }

  return async function expandWorkflow(workflowId) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    const plan = await plansRepo.findByWorkflow(workflowId);
    if (!plan?.slots?.length) {
      throw badRequest("PLAN_REQUIRED", "Generate a plan before expanding the dataset.");
    }

    // Combinations the planner marked impossible carry no instruction, so expanding them
    // would queue a GPU job to render nothing. They stay in the plan for display only.
    const slots = plan.slots.filter((slot) => slot.skipped !== true);
    if (slots.length === 0) {
      throw badRequest(
        "PLAN_FULLY_SKIPPED",
        "Every slot in this plan was skipped as impossible. Adjust the axes and regenerate.",
      );
    }

    // A slot the planner never answered has no instruction to edit with; it is fixed by
    // that slot's own Regenerate, never by sending an empty edit to a GPU.
    const unanswered = slots.filter((slot) => slot.needs_instruction === true);
    if (unanswered.length > 0) {
      throw badRequest(
        "PLAN_INCOMPLETE",
        `${unanswered.length} slot(s) in this plan have no instruction yet. Regenerate them before generating.`,
      );
    }

    const references = await referencesRepo.listByWorkflow(workflowId);
    if (references.length === 0) {
      throw badRequest("REFERENCES_REQUIRED", "Upload at least one reference image first.");
    }

    const existing = await datasetItemsRepo.listByWorkflow(workflowId);
    if (existing.length > 0) {
      throw conflict(
        "ALREADY_EXPANDED",
        "This workflow already has dataset items — regenerate the ones you want to change.",
      );
    }

    // Checked before the first row is written: a workflow half-expanded against a missing
    // endpoint is worse than one that was never expanded, and it would then be stuck on
    // the "already expanded" guard above.
    if (slots.some((slot) => slot.operation !== "reuse") || referenceClothingInstruction(workflow)) {
      await runpodEndpoints.forKind("qwen_edit");
      await ensurePool.forKind("qwen_edit");
    }

    // Insert every slot as pending first so Review can paint skeleton tiles immediately
    // while RunPod jobs are still being submitted.
    const referenceById = new Map(references.map((reference) => [reference.id, reference]));
    const pending = [];
    for (const [index, slot] of slots.entries()) {
      const selected = slot.source_reference_id ? referenceById.get(slot.source_reference_id) : null;
      const reference = selected ?? references[index % references.length];
      if (slot.source_reference_id && !selected) {
        throw badRequest(
          "PLAN_REFERENCE_MISSING",
          `Plan slot ${slot.slot_id} points to a reference that no longer exists. Regenerate the plan.`,
        );
      }
      // A photo reused as it is still wears its own clothing, so a clothing change turns
      // it into a clothing-only edit.
      const dressReuse = slot.operation === "reuse" && referenceClothingInstruction(workflow);
      const instruction = dressReuse || dressedInstruction(workflow, slot.instruction);
      const item = await datasetItemsRepo.insert({
        workflowId,
        slotId: slot.slot_id,
        label: slot.label,
        instruction,
        sourceReferenceId: reference.id,
        status: "pending",
      });
      pending.push({ item, reference, operation: dressReuse ? "edit" : (slot.operation ?? "edit") });
    }


    // A set made only of edits holds no real photo, so the editor's own look becomes the
    // one thing every image shares and trains into the trigger. When the plan reuses no
    // reference, the first one joins the dataset after the planned images. When the
    // clothing changes it joins as a clothing-only edit, so every image wears the same.
    if (!slots.some((slot) => slot.operation === "reuse")) {
      const reference = references[0];
      const instruction = referenceClothingInstruction(workflow);
      const item = await datasetItemsRepo.insert({
        workflowId,
        slotId: REFERENCE_SLOT_ID,
        label: REFERENCE_LABEL,
        instruction,
        sourceReferenceId: reference.id,
        status: "pending",
      });
      pending.push({ item, reference, operation: instruction ? "edit" : "reuse" });
    }

    // Returned in plan order, the reference last, whichever way each image is made.
    const stored = new Map();
    const editEntries = [];
    for (const { item, reference, operation } of pending) {
      if (operation === "reuse") {
        stored.set(item.id, await storeUnedited(item, reference));
        continue;
      }
      editEntries.push({ item, reference });
    }

    if (editEntries.length) {
      const settings = await settingsRepo.find();
      const [firstBatch, ...otherBatches] = dealAcrossWorkers(editEntries, intendedLimit(settings?.workerLimits, "qwen_edit"));
      try {
        await submitDatasetBatch({ workflowId, entries: firstBatch });
      } catch (cause) {
        // RunPod definitely refused the batch (an unknown outcome returns normally and is
        // reconciled). Leaving the items would trip the "already expanded" guard, and the
        // next Generate would retry them one job at a time without the reference photo.
        await datasetItemsRepo.removeByWorkflow(workflowId);
        throw cause;
      }
      const markGenerating = async (batch) => {
        for (const { item } of batch) stored.set(item.id, await datasetItemsRepo.update(item.id, { status: "generating" }));
      };
      await markGenerating(firstBatch);
      for (const batch of otherBatches) {
        // Once one batch is running the set cannot be withdrawn. A later refusal marks
        // only its own items failed, and Review regenerates them one at a time.
        try {
          await submitDatasetBatch({ workflowId, entries: batch });
          await markGenerating(batch);
        } catch {
          for (const { item } of batch) stored.set(item.id, await datasetItemsRepo.findById(item.id));
        }
      }
    }

    return pending.map(({ item }) => stored.get(item.id));
  };
}
