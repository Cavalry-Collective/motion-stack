import { notFound } from "../../../shared/utils/errors.js";
import { nextVersionName, versionStem } from "../domain/workflow.js";

/**
 * Duplicate as v2 (specs/010-redesign FR-023, contracts/api.md): a new LoRA with the same
 * references, family, plan and planner instructions, named for the next free version.
 * Never the dataset items, so the copy's Dataset starts from its plan.
 *
 * References share the stored files rather than copying the bytes. The plan's slots name
 * the reference each image is edited from, so they are pointed at the copy's own rows;
 * left alone they would reference the original LoRA's.
 */
export function makeDuplicateWorkflow({ workflowsRepo, plansRepo, referencesRepo, trainingTargetsRepo, withTransaction }) {
  return async function duplicateWorkflow(workflowId) {
    return withTransaction(async (client) => {
      const original = await workflowsRepo.findById(workflowId, client);
      if (!original) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

      const [plan, references, targets, taken] = await Promise.all([
        plansRepo.findByWorkflow(workflowId, client),
        referencesRepo.listByWorkflow(workflowId, client),
        trainingTargetsRepo.listByWorkflow(workflowId, client),
        workflowsRepo.listVersionNames(versionStem(original.name), client),
      ]);

      const copy = await workflowsRepo.insert(
        {
          name: nextVersionName(original.name, taken),
          triggerWord: original.triggerWord,
          type: original.type,
          family: original.family,
          description: original.description,
          clothingMode: original.clothingMode,
          clothingDescription: original.clothingDescription,
        },
        client,
      );

      const referenceIds = new Map();
      for (const reference of references) {
        const copied = await referencesRepo.insert(
          {
            workflowId: copy.id,
            position: reference.position,
            pathname: reference.pathname,
            thumbnailPathname: reference.thumbnailPathname,
            label: reference.label,
          },
          client,
        );
        referenceIds.set(reference.id, copied.id);
      }

      // With references and a plan the copy is ready for Dataset; Subject is still where
      // it opens (the studio navigates there).
      const currentStep = plan ? "plan" : references.length ? "references" : "start";
      const updated = await workflowsRepo.update(copy.id, { sourceMode: original.sourceMode, currentStep }, client);

      if (plan) {
        await plansRepo.upsert(
          {
            workflowId: copy.id,
            model: plan.model,
            axes: plan.axes,
            imageCount: plan.imageCount,
            recipe: plan.recipe,
            slots: plan.slots.map((slot) =>
              slot.source_reference_id && referenceIds.has(slot.source_reference_id)
                ? { ...slot, source_reference_id: referenceIds.get(slot.source_reference_id) }
                : slot,
            ),
            generatedAt: plan.generatedAt,
          },
          client,
        );
        if (plan.plannerPrompt) await plansRepo.setPlannerPrompt(copy.id, plan.plannerPrompt, client);
      }

      // One checkpoint per LoRA (research R6): the copy takes the first, untrained.
      const [target] = targets;
      if (target) {
        await trainingTargetsRepo.insert(
          {
            workflowId: copy.id,
            family: target.family,
            checkpointId: target.checkpointId,
            checkpointDisplay: target.checkpointDisplay,
            params: target.params,
            outputName: target.outputName,
          },
          client,
        );
      }

      return updated;
    });
  };
}
