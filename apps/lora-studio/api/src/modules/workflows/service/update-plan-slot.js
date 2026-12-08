import { badRequest, conflict, notFound } from "../../../shared/utils/errors.js";
import { derivedAxes, resetSlot, tuneSlot } from "../domain/composition.js";

/**
 * PATCH /workflows/:id/plan/slots/:slotId — one change to one slot.
 *
 * `{instruction}` marks the slot hand_edited so a later regenerate preserves it
 * (../domain/planner.js normalizePlannerResponse). When the workflow is already
 * expanded, the matching dataset item gets the same text so image regenerate uses it.
 *
 * `{skipped}` overrides the planner's verdict. `{attributes}` and `{reset: true}` are the
 * composition's: they change what the slot depicts, so its instruction is owed again.
 */
export function makeUpdatePlanSlot({ plansRepo, datasetItemsRepo }) {
  return async function updatePlanSlot(workflowId, slotId, { instruction, skipped, attributes, reset }) {
    const plan = await plansRepo.findByWorkflow(workflowId);
    if (!plan) throw notFound("PLAN_NOT_FOUND", "This workflow has no plan yet.");

    const index = plan.slots.findIndex((slot) => slot.slot_id === slotId);
    if (index === -1) throw notFound("SLOT_NOT_FOUND", `Slot ${slotId} was not found.`);

    const slots = [...plan.slots];

    if (attributes !== undefined || reset) {
      if (typeof slots[index].band !== "string") {
        throw badRequest("PLAN_SLOT_NOT_COMPOSED", `Slot ${slotId} was planned by axes and has no attributes to tune.`);
      }
      const items = await datasetItemsRepo.listByWorkflow(workflowId);
      if (items.length > 0) {
        throw conflict(
          "PLAN_LOCKED",
          "This dataset has already been generated; its composition can no longer change.",
        );
      }
      slots[index] = reset ? resetSlot(slots[index]) : tuneSlot(slots[index], attributes);
      return plansRepo.upsert({ workflowId, slots, axes: derivedAxes(slots) });
    }

    // Overriding the planner's verdict is recorded as a decision, not just a state, so a
    // later regenerate honours it (../domain/planner.js normalizePlannerResponse). null
    // hands the slot back to the planner.
    if (skipped !== undefined) {
      const next = { ...slots[index] };
      if (skipped === null) {
        delete next.skip_override;
      } else {
        next.skip_override = skipped ? "skip" : "keep";
      }

      if (skipped === true) {
        next.skipped = true;
        next.instruction = "";
        delete next.needs_instruction;
      } else {
        delete next.skipped;
        delete next.skip_reason;
        // Restored with nothing to render from: the row asks for its own regenerate.
        if (!next.instruction) next.needs_instruction = true;
      }

      slots[index] = next;
      // The stored count is what the rest of the app quotes, so a manual skip has to move
      // it — otherwise the plan claims images it will never render.
      const imageCount = slots.filter(
        (slot) => slot.skipped !== true && slot.needs_instruction !== true,
      ).length;
      return plansRepo.upsert({ workflowId, slots, imageCount });
    }

    slots[index] = {
      ...slots[index],
      instruction,
      operation: "edit",
      hand_edited: true,
    };
    delete slots[index].needs_instruction;

    const updated = await plansRepo.upsert({ workflowId, slots });

    if (datasetItemsRepo) {
      const items = await datasetItemsRepo.listByWorkflow(workflowId);
      for (const item of items) {
        if (item.slotId !== slotId) continue;
        if (item.status === "generating" || item.status === "pending") continue;
        if (item.instruction === instruction) continue;
        await datasetItemsRepo.update(item.id, { instruction });
      }
    }

    return updated;
  };
}
