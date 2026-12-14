import { badGateway, badRequest, notFound } from "../../../shared/utils/errors.js";
import { DEFAULT_PLANNER_PROVIDER, resolveModel } from "../../gemini/domain/gemini-port.js";
import { defaultAxesFromDefaults } from "../../settings/domain/axes-catalog.js";
import { withRecommendedDefaults } from "../../settings/domain/recommended-defaults.js";
import { promptForFamily } from "../../settings/domain/prompt-for-family.js";
import { derivedAxes, isComposed } from "../domain/composition.js";
import {
  assertDatasetSizeWithinLimit,
  buildPlannerPrompt,
  buildSlotSkeleton,
  chooseReferenceKey,
  productImageCount,
  PLANNER_SCHEMA,
  normalizePlannerResponse,
} from "../domain/planner.js";
import { clothingRule } from "../domain/clothing.js";

/**
 * POST /workflows/:id/plan — (re)generates slot instructions via Gemini.
 * An axis plan's image count is its LoRA's effort, taken as a balanced share of the
 * cartesian product of its axes (every combination when there are fewer).
 * Full regenerate replaces prior hand-edited slot text (unless preserve_hand_edited).
 *
 * When the workflow is already expanded, each existing dataset item's instruction
 * is updated to match its plan slot so a later "regenerate image" uses the new text.
 * Image pixels are not re-run here — Review still has to regenerate those tiles.
 */
/**
 * Measured on a real 30-slot plan off one reference: 27.4s on the fast tier against 88.5s
 * on the reasoning one, for instructions that matched operation, reference and wording.
 * The whole plan is written inside one request, so 88s was close enough to the serverless
 * ceiling to be a reliability problem as well as a slow screen.
 */
const PLANNER_TIER = "fast";

export function makeGeneratePlan({
  workflowsRepo,
  referencesRepo,
  plansRepo,
  geminiPort,
  settingsRepo,
  datasetItemsRepo,
  storagePort,
}) {
  return async function generatePlan(workflowId, { guidance, preserve_hand_edited: preserveHandEdited } = {}) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    const settings = await settingsRepo.find();
    const defaults = withRecommendedDefaults(settings?.defaults);
    const existingPlan = await plansRepo.findByWorkflow(workflowId);
    const references = referencesRepo ? await referencesRepo.listByWorkflow(workflowId) : [];
    // A composed plan already lists its images; the planner writes for exactly those.
    // An axis plan is the cartesian product of its axes, built here.
    const composed = isComposed(existingPlan);
    const axes = composed
      ? derivedAxes(existingPlan.slots)
      : existingPlan?.axes?.length
        ? existingPlan.axes
        : defaultAxesFromDefaults(defaults, workflow.type);

    if (!composed) {
      const productCount = productImageCount(axes);
      if (productCount < 1) {
        throw badRequest(
          "PLAN_AXES_EMPTY",
          "Select at least one coverage axis with values before generating instructions.",
        );
      }
      assertDatasetSizeWithinLimit(axes);
    }

    // The LoRA's own instructions win, then its family's from Settings; type
    // preservation is separate.
    const template =
      existingPlan?.plannerPrompt ?? promptForFamily(defaults, "planner_prompt", workflow.family ?? "sdxl");
    // Asked the same way the adapter resolves it, so what the plan records is what ran.
    // Deriving it separately here meant the stored name could describe a call that never
    // happened — it keyed off XAI_API_KEY while the router keys off planner_provider.
    const model = resolveModel({
      provider: defaults.planner_provider ?? DEFAULT_PLANNER_PROVIDER,
      tier: PLANNER_TIER,
      configuredModel: typeof defaults.planner_model === "string" ? defaults.planner_model : null,
    });

    const skeleton = composed
      ? existingPlan.slots.map((slot) => ({ slotId: slot.slot_id, label: slot.label }))
      : buildSlotSkeleton({ axes, effort: workflow.effort });
    // The repair pass re-asks with the same shell and a shorter slot list, so a retried
    // slot is written under exactly the rules its neighbours were.
    const promptForSlots = (slotSkeleton) =>
      buildPlannerPrompt({ workflow, axes, slotSkeleton, guidance, template, defaults, references });
    const prompt = promptForSlots(skeleton);
    const images = storagePort && references.length
      ? await Promise.all(
          references.map(async (reference) => {
            const image = await storagePort.read(reference.pathname);
            if (!image) {
              throw badRequest(
                "REFERENCE_IMAGE_MISSING",
                `The reference image at position ${reference.position} is unavailable.`,
              );
            }
            return { key: `R${reference.position}`, ...image };
          }),
        )
      : [];
    const raw = await geminiPort.generateJson(prompt, PLANNER_SCHEMA, { images, tier: PLANNER_TIER });
    const slots = normalizePlannerResponse({
      raw,
      skeleton,
      previousSlots: existingPlan?.slots ?? [],
      // Explicit regenerate overwrites custom edits; opt-in to keep them.
      preserveHandEdited: preserveHandEdited === true,
    });

    const referenceByKey = new Map(references.map((reference) => [`R${reference.position}`, reference]));
    // A clothing change means no reference can stand in for a slot unedited.
    const allowReuse = clothingRule(workflow) === null;
    const resolve = (candidates) => resolveReferences({ slots: candidates, references, referenceByKey, raw, allowReuse });

    // Resolved before the repair pass: a reuse the photo does not match becomes an edit
    // with no instruction, and only the repair pass can still write it one in this request.
    resolve(slots.filter((slot) => slot.skipped !== true && slot.needs_instruction !== true));

    // Measured against grok-4.5 on a 60-slot plan: roughly one call in three drops the
    // instruction for a slot it did not skip. Re-asking for only those slots is cheap —
    // the prompt carries three of them instead of sixty — so the reviewer never sees a
    // whole regenerate fail over one gap. Whatever is still missing after this is left
    // for the per-slot Regenerate button rather than failing the plan.
    await repairMissingInstructions({ slots, promptForSlots, geminiPort, images });

    // Two kinds of row take no further part: combinations the planner pruned as
    // impossible, and ones it never answered even after the repair pass. Both travel to
    // the repo so the Plan screen can show them — the second with its own Regenerate.
    const renderable = slots.filter(
      (slot) => slot.skipped !== true && slot.needs_instruction !== true,
    );
    if (renderable.length === 0) {
      throw badGateway(
        "PLANNER_PRUNED_EVERYTHING",
        "The planner marked every slot as impossible, which leaves no dataset to generate.",
      );
    }
    // The slots the repair pass answered, which may carry a fresh reference choice.
    resolve(renderable);
    const imageCount = renderable.length;

    const plan = await plansRepo.upsert({
      workflowId,
      model,
      axes,
      imageCount,
      slots,
      generatedAt: new Date(),
    });

    // Push new instructions + coverage labels onto existing tiles (by slot id) so
    // Review renames when axes change and image regenerate uses the new instruction
    // without requiring a re-expand.
    if (datasetItemsRepo) {
      const items = await datasetItemsRepo.listByWorkflow(workflowId);
      if (items.length > 0) {
        // Pruned slots are excluded, so an item whose combination is now impossible keeps
        // the instruction it was rendered with rather than being blanked. Review is where
        // an image the plan no longer wants gets removed.
        const bySlotId = new Map(renderable.map((slot) => [slot.slot_id, slot]));
        for (const item of items) {
          if (!item.slotId) continue;
          const slot = bySlotId.get(item.slotId);
          if (!slot) continue;
          // Skip in-flight jobs so we don't change the text mid-render.
          if (item.status === "generating" || item.status === "pending") continue;
          const nextInstruction =
            typeof slot.instruction === "string" && slot.instruction.length > 0
              ? slot.instruction
              : null;
          const nextLabel =
            typeof slot.label === "string" && slot.label.length > 0 ? slot.label : null;
          const nextSourceReferenceId =
            typeof slot.source_reference_id === "string" && slot.source_reference_id.length > 0
              ? slot.source_reference_id
              : null;
          if (
            (nextInstruction === null || item.instruction === nextInstruction) &&
            (nextLabel === null || item.label === nextLabel) &&
            (nextSourceReferenceId === null || item.sourceReferenceId === nextSourceReferenceId)
          ) {
            continue;
          }
          await datasetItemsRepo.update(item.id, {
            ...(nextInstruction !== null && item.instruction !== nextInstruction
              ? { instruction: nextInstruction }
              : {}),
            ...(nextLabel !== null && item.label !== nextLabel ? { label: nextLabel } : {}),
            ...(nextSourceReferenceId !== null && item.sourceReferenceId !== nextSourceReferenceId
              ? { sourceReferenceId: nextSourceReferenceId }
              : {}),
          });
        }
      }
    }

    return plan;
  };
}

/**
 * Turns each slot's planner reference key into the stored reference it edits or reuses,
 * mutating the slots in place. A slot with no key left (already resolved, or a kept hand
 * edit) is passed over.
 */
function resolveReferences({ slots, references, referenceByKey, raw, allowReuse }) {
  for (const slot of slots) {
    // A hand-edited slot kept through the rewrite was never re-asked, so it carries the
    // source it was written against rather than a fresh planner key.
    if (references.length > 0 && !slot.reference_key && !slot.source_reference_id) {
      throw badRequest(
        "PLANNER_INVALID_REFERENCE",
        `The planner did not select a reference for ${slot.slot_id}.`,
      );
    }
    if (!slot.reference_key) continue;
    const choice = raw.references?.length
      ? chooseReferenceKey({
          references: raw.references,
          preferredKey: slot.reference_key,
          label: slot.label,
        })
      : { key: slot.reference_key, exact: slot.operation === "reuse" };
    const reference = referenceByKey.get(choice.key);
    if (!reference) {
      throw badRequest(
        "PLANNER_INVALID_REFERENCE",
        `The planner selected an unknown reference for ${slot.slot_id}.`,
      );
    }
    slot.source_reference_id = reference.id;
    slot.source_reference_position = reference.position;
    delete slot.reference_key;
    if (choice.exact && allowReuse) {
      slot.operation = "reuse";
      slot.instruction = "";
    } else {
      slot.operation = "edit";
      if (!slot.instruction) slot.needs_instruction = true;
    }
  }
}

/** How many extra rounds the planner gets to fill in slots it left unanswered. */
const REPAIR_ROUNDS = 3;

/**
 * Re-asks the planner for only the slots it answered without an instruction, mutating
 * them in place as they come back. Each round asks for strictly fewer slots than the
 * last, so it terminates whether or not the planner cooperates; anything still missing
 * keeps `needs_instruction` and is regenerated one slot at a time from the Plan screen.
 *
 * A failed round is not fatal — the slot is no worse off than before the call.
 *
 * @param {{
 *   slots: { slot_id: string, label: string, instruction: string, needs_instruction?: boolean }[],
 *   promptForSlots: (skeleton: { slotId: string, label: string }[]) => string,
 *   geminiPort: { generateJson: Function },
 *   images: unknown[],
 * }} input
 */
async function repairMissingInstructions({ slots, promptForSlots, geminiPort, images }) {
  for (let round = 0; round < REPAIR_ROUNDS; round += 1) {
    const missing = slots.filter((slot) => slot.needs_instruction === true);
    if (missing.length === 0) return;

    let answer;
    try {
      answer = await geminiPort.generateJson(
        promptForSlots(missing.map((slot) => ({ slotId: slot.slot_id, label: slot.label }))),
        PLANNER_SCHEMA,
        { images, tier: PLANNER_TIER },
      );
    } catch {
      // The round is lost, not the plan. Try again, or fall through to per-slot repair.
      continue;
    }

    const bySlotId = new Map(
      (Array.isArray(answer?.slots) ? answer.slots : [])
        .filter((slot) => slot && typeof slot.slot_id === "string")
        .map((slot) => [slot.slot_id, slot]),
    );

    for (const slot of missing) {
      const candidate = bySlotId.get(slot.slot_id);
      const instruction =
        typeof candidate?.instruction === "string" ? candidate.instruction.trim() : "";
      if (!instruction) continue;

      slot.instruction = instruction;
      delete slot.needs_instruction;
      if (candidate.reference_key) slot.reference_key = candidate.reference_key;
      // A slot that already holds a reference got here because that photo did not fit
      // as it is, so without a new choice it can only be an edit of it.
      slot.operation =
        slot.source_reference_id && !candidate.reference_key ? "edit" : (candidate.operation ?? "edit");
      if (Array.isArray(candidate.changes)) slot.changes = candidate.changes;
    }
  }
}
