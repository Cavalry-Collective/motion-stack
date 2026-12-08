import { badRequest, conflict, notFound } from "../../../shared/utils/errors.js";
import { derivedAxes, plannedCount, removeSlot } from "../domain/composition.js";

/**
 * DELETE /workflows/:id/plan/slots/:slotId — drops one planned image from a composed
 * plan. Unlike a skip, which keeps the row to show what the planner ruled out, a removed
 * slot is gone: the band closes up and the ids renumber. The next recipe move may refill
 * the band with a fresh default slot — removal is a decision about an image, not a
 * standing veto on the count.
 *
 * Returns the plan, not 204: the screen needs the renumbered slots straight away.
 */
export function makeRemovePlanSlot({ plansRepo, datasetItemsRepo }) {
  return async function removePlanSlot(workflowId, slotId) {
    const plan = await plansRepo.findByWorkflow(workflowId);
    if (!plan) throw notFound("PLAN_NOT_FOUND", "This workflow has no plan yet.");
    if (!plan.recipe) {
      throw badRequest("PLAN_SLOT_NOT_COMPOSED", "Only a composed plan can drop a slot; skip it instead.");
    }
    if (!plan.slots.some((slot) => slot.slot_id === slotId)) {
      throw notFound("SLOT_NOT_FOUND", `Slot ${slotId} was not found.`);
    }

    const items = await datasetItemsRepo.listByWorkflow(workflowId);
    if (items.length > 0) {
      throw conflict(
        "PLAN_LOCKED",
        "This dataset has already been generated; its composition can no longer change.",
      );
    }

    const slots = removeSlot(plan.slots, slotId);
    return plansRepo.upsert({
      workflowId,
      slots,
      axes: derivedAxes(slots),
      imageCount: plannedCount(slots),
    });
  };
}
