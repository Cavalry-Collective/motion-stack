import { badRequest, conflict, notFound } from "../../../shared/utils/errors.js";
import { furthestStep } from "../domain/workflow.js";

/** Rename / type / step advance / description / source_mode — a plain patch onto the row,
 * except `current_step`, which the domain clamps so progress only moves forward
 * (workflow.js `furthestStep`): going back to an earlier screen and pressing Next
 * there used to rewind the workflow's recorded position, un-completing real work. */
export function makeUpdateWorkflow({ workflowsRepo, datasetItemsRepo, plansRepo, updatePlanSettings }) {
  return async function updateWorkflow(workflowId, patch) {
    const existing = await workflowsRepo.findById(workflowId);
    if (!existing) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    const currentStep =
      patch.current_step == null
        ? null
        : furthestStep({
            currentStep: existing.currentStep,
            requestedStep: patch.current_step,
            // A patch may set the source mode in the same call, and the new mode is
            // the one whose path the step has to be measured along.
            sourceMode: patch.source_mode ?? existing.sourceMode,
          });

    // Captions are written in the family's form (tags for SDXL, prose for Flux and Krea),
    // so the family may change freely until the first caption exists and never after:
    // moving it then would silently invalidate a captioned dataset. No training target can exist yet either, since Train follows captioning.
    if (patch.family != null && existing.family != null && patch.family !== existing.family) {
      const { captioned } = await datasetItemsRepo.summary(workflowId);
      if (captioned > 0) {
        throw conflict(
          "WORKFLOW_FAMILY_SET",
          "This LoRA's dataset is already captioned for another model family. Duplicate it to change the family.",
        );
      }
    }

    // The plan is drafted for the LoRA's type, so the type is free to change on Subject
    // and fixed once Dataset has drafted a plan from it.
    if (patch.type != null && patch.type !== existing.type && (await plansRepo.findByWorkflow(workflowId))) {
      throw conflict(
        "WORKFLOW_TYPE_SET",
        "This LoRA already has a dataset plan for its type. Duplicate it to change the type.",
      );
    }

    // Effort sets how many images a generated dataset holds, so it is fixed once any
    // exist. An uploaded dataset's size is the creator's own, so there it stays open.
    const effortChanges = patch.effort != null && patch.effort !== existing.effort;
    if (effortChanges && existing.sourceMode !== "upload_dataset") {
      const { total } = await datasetItemsRepo.summary(workflowId);
      if (total > 0) {
        throw conflict(
          "WORKFLOW_EFFORT_SET",
          "This LoRA's dataset is already generated at its effort. Duplicate it to change the effort.",
        );
      }
    }

    // Custom clothing is only a choice once there is something to dress the subject in.
    const clothingMode = patch.clothing_mode ?? existing.clothingMode;
    const clothingDescription = patch.clothing_description ?? existing.clothingDescription;
    if (clothingMode === "custom" && !clothingDescription) {
      throw badRequest("CLOTHING_DESCRIPTION_REQUIRED", "Describe the clothing to use, or pick another option.");
    }

    const updated = await workflowsRepo.update(workflowId, {
      name: patch.name ?? null,
      type: patch.type ?? null,
      triggerWord: patch.trigger_word ?? null,
      family: patch.family ?? null,
      currentStep,
      description: patch.description ?? null,
      sourceMode: patch.source_mode ?? null,
      clothingMode: patch.clothing_mode ?? null,
      clothingDescription: patch.clothing_description ?? null,
      recommendedWeight: patch.recommended_weight ?? null,
      effort: patch.effort ?? null,
      testPrompts: patch.test_prompts,
    });
    if (!updated) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    // A character plan already composed is resized to the new effort, so Dataset shows
    // the count the creator just chose.
    if (effortChanges && (await plansRepo.findByWorkflow(workflowId))?.recipe) {
      await updatePlanSettings(workflowId, { recipe: {} });
    }
    return updated;
  };
}
