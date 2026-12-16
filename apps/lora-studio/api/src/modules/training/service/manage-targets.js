import { badRequest, conflict, notFound } from "../../../shared/utils/errors.js";
import { finalFile } from "../domain/train-job.js";
import {
  buildOutputName,
  enabledFamilies,
  mergeParams,
  paramsFromSettings,
} from "../domain/training-params.js";

/**
 * Targets CRUD under a workflow. Four
 * tiny use cases that share one guard, so they are built together rather than as four
 * files repeating the same lookup.
 *
 * A target row always carries a *complete* param set: the family defaults merged with
 * whatever the caller changed. The train call then sends the row verbatim, so what a
 * human saw on the Targets screen is exactly what reaches the GPU.
 */
export function makeManageTargets({
  workflowsRepo,
  trainingTargetsRepo,
  checkpointsRepo,
  runsRepo,
  settingsRepo,
  env,
  withTransaction,
}) {
  async function requireWorkflow(workflowId) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");
    return workflow;
  }

  async function requireTarget(targetId) {
    const target = await trainingTargetsRepo.findById(targetId);
    if (!target) throw notFound("TARGET_NOT_FOUND", "That training target was not found.");
    return target;
  }

  return {
    async listTargets(workflowId) {
      await requireWorkflow(workflowId);
      const targets = await trainingTargetsRepo.listByWorkflow(workflowId);

      // Resolved, not as stored: Settings → Training is where the recipe is edited, and
      // start-training re-resolves the same way at submit. Showing the row's own params
      // would print numbers that are not the ones the run will use — a target created
      // before the operator last edited Settings carries whatever it was born with.
      const settings = await settingsRepo.find();
      return {
        data: targets.map((target) => ({
          ...target,
          params: paramsFromSettings(target.family, settings?.defaults),
        })),
      };
    },

    async createTarget(workflowId, { checkpoint_id: checkpointId, family, params, output_name: outputName }) {
      const workflow = await requireWorkflow(workflowId);

      // The workflow's family is chosen at Start and everything downstream — the caption
      // form above all — is written for it. So the checkpoint is optional here: leave it
      // out and the target starts from that family's base model.
      const baseFamily = workflow.family ?? family;
      const resolvedId = checkpointId ?? (baseFamily ? (await checkpointsRepo.findBase(baseFamily))?.id : undefined);
      if (!resolvedId) {
        throw badRequest(
          "CHECKPOINT_REQUIRED",
          "There is no base checkpoint to start from for this workflow's family. Name a checkpoint.",
        );
      }

      const checkpoint = await checkpointsRepo.findById(resolvedId);
      if (!checkpoint) {
        throw badRequest("CHECKPOINT_UNKNOWN", `No catalogue checkpoint with id "${resolvedId}".`);
      }
      // A workflow trains one architecture. Its captions are written in that family's
      // form, so a target of another family would train on captions shaped for something
      // else. Workflows that predate the Start-step choice have no family and are left
      // alone — they already carry whatever targets they were given.
      if (workflow.family && checkpoint.family !== workflow.family) {
        throw badRequest(
          "CHECKPOINT_FAMILY_MISMATCH",
          `${checkpoint.display} is a ${checkpoint.family} checkpoint, but this workflow trains ${workflow.family}.`,
        );
      }
      if (!enabledFamilies(env).includes(checkpoint.family)) {
        throw badRequest(
          "CHECKPOINT_FAMILY_DISABLED",
          `${checkpoint.display} (${checkpoint.family}) is not enabled on this deployment.`,
        );
      }
      if (family && family !== checkpoint.family) {
        throw badRequest(
          "CHECKPOINT_FAMILY_MISMATCH",
          `${checkpoint.display} is a ${checkpoint.family} checkpoint, not ${family}.`,
        );
      }

      // One checkpoint per LoRA: choosing another before
      // training replaces the choice, so switching is one action. A run that trained, or
      // is training, holds the choice: swapping would orphan its files. A stopped or
      // failed run left none, so it frees the choice again.
      const existing = await trainingTargetsRepo.listByWorkflow(workflowId);
      for (const target of existing) {
        const runs = await runsRepo.listByTarget(target.id);
        if (runs.some((run) => HOLDING_RUN_STATUSES.includes(run.status))) {
          throw conflict(
            "TARGET_LOCKED",
            `This LoRA is already trained on ${target.checkpointDisplay ?? target.checkpointId}. Duplicate it to train on another checkpoint.`,
          );
        }
      }

      // Settings → Training owns the recipe; the Targets screen only displays it. An
      // explicit `params` on the request still wins, so the API stays usable on its own.
      const settings = await settingsRepo.find();
      const merged = mergeParams(
        checkpoint.family,
        params,
        paramsFromSettings(checkpoint.family, settings?.defaults),
      );
      assertSaveEveryFits(merged);

      return withTransaction(async (client) => {
        for (const target of existing) await trainingTargetsRepo.remove(target.id, client);
        return trainingTargetsRepo.insert(
          {
            workflowId,
            family: checkpoint.family,
            checkpointId: checkpoint.id,
            checkpointDisplay: checkpoint.display,
            params: merged,
            outputName: outputName ?? buildOutputName({ workflowName: workflow.name, family: checkpoint.family }),
          },
          client,
        );
      });
    },

    async updateTarget(targetId, { params, output_name: outputName }) {
      const target = await requireTarget(targetId);

      const merged = params ? mergeParams(target.family, params, target.params) : null;
      if (merged) assertSaveEveryFits(merged);

      return trainingTargetsRepo.update(targetId, { params: merged, outputName: outputName ?? null });
    },

    /**
     * Picks the version a target ships, and optionally one of its earlier checkpoints.
     * Only a finished run of this target with a trained file can ship; null goes back to
     * the newest run's last checkpoint.
     *
     * @param {string} targetId
     * @param {{ run_id: string | null, epoch?: number | null }} pick
     */
    async shipRun(targetId, { run_id: runId, epoch = null }) {
      await requireTarget(targetId);
      if (!runId) return trainingTargetsRepo.setShippedRun(targetId, null, null);
      const run = await runsRepo.findById(runId);
      if (!run || run.targetId !== targetId) throw notFound("RUN_NOT_FOUND", "That version is not one of this target's runs.");
      if (run.status !== "succeeded" || !Array.isArray(run.files) || run.files.length === 0) {
        throw conflict("RUN_NOT_SHIPPABLE", "Only a version that finished training can ship.");
      }
      if (epoch && !run.files.some((file) => file.epoch === epoch)) {
        throw conflict("EPOCH_NOT_SAVED", `That version saved no checkpoint at epoch ${epoch}.`);
      }
      // The last checkpoint is stored as null, so a pick of it reads the same either way.
      const last = finalFile(run.files)?.epoch;
      return trainingTargetsRepo.setShippedRun(targetId, runId, epoch && epoch !== last ? epoch : null);
    },

    async deleteTarget(targetId) {
      await requireTarget(targetId);

      // Runs cascade with the target, so a target with history would silently take its
      // trained files' provenance with it.
      const runs = await runsRepo.listByTarget(targetId);
      if (runs.length > 0) {
        throw conflict(
          "TARGET_HAS_RUNS",
          "This target has training runs — delete the workflow instead, or leave it in place.",
        );
      }

      await trainingTargetsRepo.remove(targetId);
    },
  };
}

/** Runs that have, or will have, a trained file. */
const HOLDING_RUN_STATUSES = ["queued", "running", "succeeded"];

/** apps/lora-studio/workers/CONTRACTS.md: `save_every` is in epochs and must be ≤ `epochs`. */
function assertSaveEveryFits(params) {
  if (params.save_every > params.epochs) {
    throw badRequest(
      "SAVE_EVERY_TOO_LARGE",
      `save_every (${params.save_every}) must not exceed epochs (${params.epochs}).`,
      [{ field: "save_every", message: "Must not exceed epochs." }],
    );
  }
}
