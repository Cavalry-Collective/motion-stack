import { badRequest, conflict, notFound } from "../../../shared/utils/errors.js";
import {
  DEFAULT_FOCUS,
  DEFAULT_SIZE,
  composeSlots,
  derivedAxes,
  plannedCount,
  resetTuned,
  sizeOfRecipe,
} from "../domain/composition.js";
import { assertDatasetSizeWithinLimit } from "../domain/planner.js";

/** The one type planned by composition (specs/009-plan-composition "Scope decision"). */
const COMPOSED_TYPE = "character";

/**
 * PATCH /workflows/:id/plan — configures what the next generate-plan call will build
 * against; it does not itself call the planner.
 *
 * Two shapes share the route. `image_count` / `axes` is the axis flow every type still
 * has. `recipe` / `reset_tuned` is the composition a character plan is steered by: the
 * slots are rebuilt here, so the screen can show the planned images before any
 * instruction exists. `planner_prompt` is the LoRA's own planner instructions, used by
 * every later planner call until it is reset with null.
 */
export function makeUpdatePlanSettings({ workflowsRepo, plansRepo, datasetItemsRepo }) {
  return async function updatePlanSettings(
    workflowId,
    { image_count: imageCount, axes, recipe, reset_tuned: resetTunedSlots, planner_prompt: plannerPrompt },
  ) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    if (plannerPrompt !== undefined) {
      const saved = await plansRepo.setPlannerPrompt(workflowId, plannerPrompt);
      if (imageCount === undefined && axes === undefined && recipe === undefined && !resetTunedSlots) {
        return saved;
      }
    }

    if (recipe !== undefined || resetTunedSlots) {
      return recompose(workflow, { recipe, resetTunedSlots });
    }

    if (axes) assertDatasetSizeWithinLimit(axes);

    return plansRepo.upsert({
      workflowId,
      imageCount: imageCount ?? null,
      axes: axes ?? null,
    });
  };

  async function recompose(workflow, { recipe, resetTunedSlots }) {
    if (workflow.type !== COMPOSED_TYPE) {
      throw badRequest(
        "PLAN_COMPOSITION_UNSUPPORTED",
        `Only a ${COMPOSED_TYPE} workflow is planned by composition; a ${workflow.type} one is planned by axes.`,
      );
    }
    await assertNotExpanded(workflow.id);

    const existing = await plansRepo.findByWorkflow(workflow.id);
    const focus = recipe?.focus ?? existing?.recipe?.focus ?? DEFAULT_FOCUS;
    const size = recipe?.size ?? (existing?.recipe ? sizeOfRecipe(existing.recipe, workflow.family) : DEFAULT_SIZE);
    const held = existing?.recipe ? existing.slots : [];
    const slots = composeSlots({
      family: workflow.family,
      size,
      focus,
      slots: resetTunedSlots ? resetTuned(held) : held,
    });

    return plansRepo.upsert({
      workflowId: workflow.id,
      recipe: { focus, size },
      axes: derivedAxes(slots),
      imageCount: plannedCount(slots),
      slots,
    });
  }

  /**
   * Expansion copies slot ids onto dataset items, so recomposing afterwards would
   * renumber rows that already rendered. Review is where an expanded dataset changes.
   */
  async function assertNotExpanded(workflowId) {
    const items = await datasetItemsRepo.listByWorkflow(workflowId);
    if (items.length > 0) {
      throw conflict(
        "PLAN_LOCKED",
        "This dataset has already been generated; its composition can no longer change.",
      );
    }
  }
}
