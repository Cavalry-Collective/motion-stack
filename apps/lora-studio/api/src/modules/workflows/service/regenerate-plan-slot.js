import { badGateway, notFound } from "../../../shared/utils/errors.js";
import { defaultAxesFromDefaults } from "../../settings/domain/axes-catalog.js";
import { promptForFamily } from "../../settings/domain/prompt-for-family.js";
import { withRecommendedDefaults } from "../../settings/domain/recommended-defaults.js";
import { buildPlannerPrompt, PLANNER_SCHEMA } from "../domain/planner.js";

/**
 * POST /workflows/:id/plan/slots/:slotId/regenerate — asks the planner for one slot.
 *
 * The full regenerate already re-asks for anything it left blank (generate-plan.js), so
 * this is the manual escape hatch for a slot that survived every repair round: it is the
 * only way to fix one slot without discarding the other fifty-nine.
 *
 * The prompt is the same shell the plan was written under, carrying just this slot, so a
 * regenerated instruction reads like its neighbours rather than like a one-off.
 */
export function makeRegeneratePlanSlot({
  workflowsRepo,
  plansRepo,
  referencesRepo,
  settingsRepo,
  geminiPort,
  storagePort,
  datasetItemsRepo,
}) {
  return async function regeneratePlanSlot(workflowId, slotId) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    const plan = await plansRepo.findByWorkflow(workflowId);
    if (!plan) throw notFound("PLAN_NOT_FOUND", "This workflow has no plan yet.");

    const index = plan.slots.findIndex((slot) => slot.slot_id === slotId);
    if (index === -1) throw notFound("SLOT_NOT_FOUND", `Slot ${slotId} was not found.`);

    const settings = await settingsRepo.find();
    const defaults = withRecommendedDefaults(settings?.defaults);
    const axes = plan.axes?.length ? plan.axes : defaultAxesFromDefaults(defaults, workflow.type);
    const references = referencesRepo ? await referencesRepo.listByWorkflow(workflowId) : [];
    const target = plan.slots[index];

    const images = storagePort && references.length
      ? (
          await Promise.all(
            references.map(async (reference) => {
              const image = await storagePort.read(reference.pathname);
              return image ? { key: `R${reference.position}`, ...image } : null;
            }),
          )
        ).filter(Boolean)
      : [];

    const answer = await geminiPort.generateJson(
      buildPlannerPrompt({
        workflow,
        axes,
        slotSkeleton: [{ slotId: target.slot_id, label: target.label }],
        template: plan.plannerPrompt ?? promptForFamily(defaults, "planner_prompt", workflow.family ?? "sdxl"),
        defaults,
        references,
      }),
      PLANNER_SCHEMA,
      { images },
    );

    const candidate = (Array.isArray(answer?.slots) ? answer.slots : []).find(
      (slot) => slot?.slot_id === slotId,
    );
    const instruction =
      typeof candidate?.instruction === "string" ? candidate.instruction.trim() : "";

    // The planner may legitimately conclude this combination cannot be rendered — the
    // same verdict the plan-wide pass reaches — so a skip is a result, not a failure.
    if (candidate?.skip === true) {
      const slots = [...plan.slots];
      slots[index] = {
        ...target,
        instruction: "",
        skipped: true,
        skip_reason:
          typeof candidate.skip_reason === "string" && candidate.skip_reason.trim()
            ? candidate.skip_reason.trim()
            : null,
      };
      delete slots[index].needs_instruction;
      return plansRepo.upsert({ workflowId, slots });
    }

    if (!instruction) {
      throw badGateway(
        "PLANNER_SLOT_UNANSWERED",
        `The planner did not write an instruction for ${slotId}. Try again, or write one yourself.`,
      );
    }

    const slots = [...plan.slots];
    const reference =
      references.find((entry) => `R${entry.position}` === candidate.reference_key) ??
      references[index % Math.max(references.length, 1)];
    slots[index] = {
      ...target,
      instruction,
      operation: "edit",
      hand_edited: false,
      ...(reference
        ? { source_reference_id: reference.id, source_reference_position: reference.position }
        : {}),
      ...(Array.isArray(candidate.changes) ? { changes: candidate.changes } : {}),
    };
    delete slots[index].needs_instruction;
    delete slots[index].skipped;
    delete slots[index].skip_reason;

    const updated = await plansRepo.upsert({ workflowId, slots });

    // Keep an already-rendered tile's instruction in step, the same way a hand edit does.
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
