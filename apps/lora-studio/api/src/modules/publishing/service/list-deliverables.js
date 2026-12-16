import { notFound } from "../../../shared/utils/errors.js";
import { shippedFile } from "../../training/domain/train-job.js";
import { estimateGpuSpend } from "../domain/gpu-spend.js";
import { buildPromptSnippet } from "../domain/listing.js";

/**
 * GET /workflows/:id/deliverables — everything the Deliver screen renders
 * (design/wizard-deliver.html): per target the shipped `.safetensors`, its intermediate
 * epoch checkpoints, the sample images the run produced, the prompt snippet to paste, and
 * the workflow's GPU spend estimate.
 *
 * Read-only and assembled from rows that already exist — no new call to RunPod, no
 * re-derivation of anything a run already recorded.
 */
export function makeListDeliverables({
  workflowsRepo,
  trainingTargetsRepo,
  runsRepo,
  publishesRepo,
  storagePort,
}) {
  return async function listDeliverables(workflowId) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    const [targets, runs, publishes] = await Promise.all([
      trainingTargetsRepo.listByWorkflow(workflowId),
      runsRepo.listByWorkflow(workflowId),
      publishesRepo.listByWorkflow(workflowId),
    ]);

    const withUrl = (file) => ({ ...file, url: storagePort.url(file.pathname) });

    const targetViews = targets.map((target) => {
      const targetRuns = runs.filter((run) => run.targetId === target.id);
      // The version the creator picked on Review ships; otherwise the newest run that
      // produced files. Other versions stay on Review but are not deliverables.
      const shippable = (run) => run.status === "succeeded" && Array.isArray(run.files) && run.files.length > 0;
      const picked = targetRuns.find((run) => run.id === target.shippedRunId && shippable(run));
      const shipped = picked ?? [...targetRuns].reverse().find(shippable);

      const files = shipped?.files ?? [];
      // An earlier checkpoint the creator picked on Review ships in place of the last one.
      const final = shippedFile(files, picked ? target.shippedEpoch : null);

      return {
        targetId: target.id,
        family: target.family,
        checkpointId: target.checkpointId,
        checkpointDisplay: target.checkpointDisplay,
        outputName: target.outputName,
        params: target.params,
        runId: shipped?.id ?? null,
        runNumber: shipped?.runNumber ?? null,
        final: final ? withUrl(final) : null,
        // "Intermediate checkpoints" on the Deliver screen — every save that is not the
        // shipped one, newest first.
        intermediates: files
          .filter((file) => file !== final)
          .map(withUrl)
          .reverse(),
        samples: samplesOf(shipped).map((pathname) => ({ pathname, url: storagePort.url(pathname) })),
        metrics: shipped?.progress?.metrics ?? null,
        promptSnippet: buildPromptSnippet({
          outputName: target.outputName,
          triggerWord: workflow.triggerWord,
        }),
      };
    });

    return {
      workflowId,
      triggerWord: workflow.triggerWord,
      targets: targetViews,
      gpuSpend: estimateGpuSpend(
        runs.map((run) => ({
          family: targets.find((target) => target.id === run.targetId)?.family ?? "sdxl",
          wallSeconds: wallSecondsOf(run),
        })),
      ),
      publishes,
    };
  };
}

/**
 * `samples` and `metrics` arrive on the train webhook's output and are written onto the
 * run's `progress` in place of the live bar they replace
 * (modules/jobs/service/handle-runpod-webhook.js). Reading them defensively keeps a run
 * recorded before that, or by a worker that emitted neither, from breaking the screen.
 */
function samplesOf(run) {
  const samples = run?.progress?.samples;
  return Array.isArray(samples) ? samples : [];
}

function wallSecondsOf(run) {
  const wall = run?.progress?.metrics?.wall_s;
  return typeof wall === "number" ? wall : null;
}
