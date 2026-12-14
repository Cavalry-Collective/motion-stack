import { randomInt } from "node:crypto";

import { buildTestSweep, defaultTestPrompt } from "../domain/train-job.js";

/**
 * Once a run succeeds, renders the LoRA's test prompt at three weights so Review opens on
 * results. The prompt is the creator's own from Train, or the dataset's first caption.
 *
 * It goes through the ordinary preview path, which already loads a LoRA at a chosen
 * weight, seed and size, so the training worker does not have to.
 */
export function makeStartPostTrainingTest({ workflowsRepo, datasetItemsRepo, runsRepo, createPreview }) {
  return async function startPostTrainingTest({ workflowId, runId }) {
    const [run, workflow] = await Promise.all([runsRepo.findById(runId), workflowsRepo.findById(workflowId)]);
    if (!run || !workflow) return null;

    const items = await datasetItemsRepo.listByWorkflow(workflow.id);
    const renders = buildTestSweep({
      testPrompt: workflow.testPrompt,
      defaultPrompt: defaultTestPrompt({ items, triggerWord: workflow.triggerWord }),
      effort: workflow.effort,
      seed: randomInt(0, 2 ** 31),
    });
    if (!renders) return null;

    return createPreview(workflow.id, { target_id: run.targetId, renders }, { source: "training" });
  };
}
