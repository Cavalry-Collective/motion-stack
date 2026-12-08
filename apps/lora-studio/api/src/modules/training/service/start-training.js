import { badRequest, conflict, notFound } from "../../../shared/utils/errors.js";
import { isTerminal } from "../../jobs/domain/job.js";
import { captionWithTrigger, selectTrainableItems } from "../domain/dataset-zip.js";
import { buildFinalSamples } from "../domain/train-job.js";
import { paramsFromSettings } from "../domain/training-params.js";

/**
 * POST /workflows/:id/train — the Targets screen's "Queue N trainings"
 * (specs/002-wrapper-api/spec.md "Targets & runs").
 *
 * One dataset, N targets, N jobs: the zip is built once and every target trains from the
 * same URL, because a LoRA is architecture-locked but the dataset is not
 * (apps/lora-studio/workers/CONTRACTS.md "`lora-train`").
 *
 * Order matters. Everything that can be checked cheaply is checked first, then the zip is
 * built, then jobs are submitted — so a workflow that fails validation has spent no GPU
 * time and written no run rows.
 */
export function makeStartTraining({
  workflowsRepo,
  trainingTargetsRepo,
  datasetItemsRepo,
  runsRepo,
  runpodEndpoints,
  buildDatasetZip,
  trainingSubmitter,
  settingsRepo,
}) {
  /**
   * Settings → Training is the only place a recipe is edited, so it has to win over
   * whatever the target row was created with — otherwise editing the parameters and then
   * pressing Queue trains the numbers the target happened to be born with. The resolved
   * set is written back, so the stored row is a record of what actually ran.
   *
   * @param {{ id: string, family: string, params: object }[]} targets
   */
  async function resolveParamsFromSettings(targets) {
    const settings = await settingsRepo.find();
    const resolved = [];
    for (const target of targets) {
      const params = paramsFromSettings(target.family, settings?.defaults);
      if (JSON.stringify(params) === JSON.stringify(target.params)) {
        resolved.push(target);
        continue;
      }
      resolved.push(await trainingTargetsRepo.update(target.id, { params, outputName: null }));
    }
    return resolved;
  }
  /**
   * A training run is the most expensive thing this app can start — tens of minutes of a
   * 24-48 GB GPU per target. Nothing about the request is idempotent, so a double-click, a
   * retried POST, or a second tab would queue the same target again and pay twice for the
   * same dataset. Requeue already refuses a run that has not finished
   * (./manage-runs.js "RUN_STILL_RUNNING"); this is the same rule at the other entry point.
   *
   * @param {{ id: string, checkpointDisplay?: string, checkpointId: string }[]} targets
   */
  async function assertNoRunInFlight(targets) {
    const busy = [];
    for (const target of targets) {
      const runs = await runsRepo.listByTarget(target.id);
      if (runs.some((run) => !isTerminal(run.status))) {
        busy.push(target.checkpointDisplay ?? target.checkpointId);
      }
    }
    if (busy.length > 0) {
      throw conflict(
        "TRAINING_ALREADY_RUNNING",
        `${busy.join(", ")} already has a training run in flight — wait for it, or terminate it first.`,
      );
    }
  }

  return async function startTraining(workflowId, { target_ids: targetIds, seed } = {}) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");
    if (!workflow.triggerWord) {
      throw badRequest(
        "TRIGGER_WORD_REQUIRED",
        "Set the workflow's trigger word before training — every caption has to start with it.",
      );
    }

    const allTargets = await trainingTargetsRepo.listByWorkflow(workflowId);
    const targets = targetIds
      ? allTargets.filter((target) => targetIds.includes(target.id))
      : allTargets;

    if (targets.length === 0) {
      throw badRequest("TARGETS_REQUIRED", "Add at least one training target first.");
    }
    if (targetIds && targets.length !== targetIds.length) {
      throw badRequest("TARGET_NOT_FOUND", "One of the selected targets is not on this workflow.");
    }

    await assertNoRunInFlight(targets);

    const resolved = await resolveParamsFromSettings(targets);

    const items = await datasetItemsRepo.listByWorkflow(workflowId);
    const trainable = selectTrainableItems(items);

    // Checked before the zip is built: a dataset uploaded against a missing endpoint is
    // wasted work, and the guard is free.
    await runpodEndpoints.forKind("lora_train");

    const dataset = await buildDatasetZip({
      workflowId,
      triggerWord: workflow.triggerWord,
      items: trainable,
      // One zip, N targets — the manifest records the largest resolution any target will
      // train at, so it never understates what the images are expected to support.
      resolution: Math.max(...resolved.map((target) => target.params.resolution ?? 1024)),
    });

    const finalSamples = buildFinalSamples(
      trainable.map((item) => captionWithTrigger({ triggerWord: workflow.triggerWord, caption: item.caption })),
    );

    const runs = [];
    for (const target of resolved) {
      runs.push(
        await trainingSubmitter.submit({
          workflowId,
          workflow,
          target,
          datasetLocator: dataset.locator,
          seed,
          finalSamples,
        }),
      );
    }

    return { dataset: { pathname: dataset.locator, bytes: dataset.bytes, count: dataset.count }, runs };
  };
}
