import { badGateway, badRequest, conflict, notFound } from "../../../shared/utils/errors.js";
import {
  buildProgressUrl,
  buildRunpodWebhookUrl,
  buildUploadCallbacks,
} from "../../../shared/utils/job-callbacks.js";
import { randomSecret } from "../../../shared/utils/secrets.js";
import { isRunpodPoolRefusal, isRunpodSubmitOutcomeUnknown, RUNPOD_JOB_POLICIES, toJobStatus } from "../../runpod/domain/runpod-port.js";
import { baseCheckpointOf } from "../../training/domain/checkpoints.js";
import { shippedFile } from "../../training/domain/train-job.js";
import { buildPreviewInput, buildPreviewUploadPrefix, SAMPLERS } from "../domain/preview-job.js";

/**
 * POST /workflows/:id/previews — one `preview-render` job for a whole batch.
 *
 * A preview renders *a trained LoRA*, so it needs a target that has actually finished a
 * run. Without one there is nothing to load and the request is a 409, not a job that
 * fails on the GPU twenty minutes later.
 */
export function makeCreatePreview({
  env,
  workflowsRepo,
  trainingTargetsRepo,
  runsRepo,
  previewBatchesRepo,
  jobsRepo,
  storagePort,
  runpodPort,
  runpodEndpoints,
  authoriseCheckpointDownload,
  checkpointsRepo,
  uploadTokenPort,
}) {
  return async function createPreview(
    workflowId,
    { target_id: targetId, checkpoint_id: renderCheckpointId, renders, description },
  ) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    const target = await trainingTargetsRepo.findById(targetId);
    if (!target || target.workflowId !== workflowId) {
      throw notFound("TARGET_NOT_FOUND", "That training target is not on this workflow.");
    }

    const run = await runsRepo.findLatestSucceededByTarget(target.id);
    if (!run) {
      throw conflict(
        "NO_TRAINED_LORA",
        `${target.checkpointDisplay ?? target.checkpointId} has no successful training run yet — train it before previewing.`,
      );
    }

    // The checkpoint the creator picked on Review, when they picked one of this run's, so
    // a new test renders what would ship.
    const file = shippedFile(run.files, target.shippedRunId === run.id ? target.shippedEpoch : null);
    if (!file?.pathname) {
      throw conflict(
        "NO_TRAINED_LORA",
        "The latest successful run recorded no .safetensors file to preview.",
      );
    }

    const badSampler = renders.find(
      (render) => render.sampler && !SAMPLERS[target.family].includes(render.sampler),
    );
    if (badSampler) {
      throw badRequest(
        "SAMPLER_NOT_SUPPORTED",
        `${badSampler.sampler} is not a ${target.family} sampler (allowed: ${SAMPLERS[target.family].join(", ")}).`,
      );
    }

    const catalogEntry = await checkpointsRepo.findById(renderCheckpointId ?? target.checkpointId);
    if (!catalogEntry && renderCheckpointId) {
      throw badRequest("CHECKPOINT_UNKNOWN", `No catalogue checkpoint with id "${renderCheckpointId}".`);
    }
    if (!catalogEntry) {
      throw badGateway(
        "CHECKPOINT_UNKNOWN",
        `Target ${target.id} names checkpoint "${target.checkpointId}", which is no longer in the catalogue.`,
      );
    }

    // A LoRA is architecture-locked (apps/lora-studio/workers/CONTRACTS.md "Supported families"), so it can
    // move between checkpoints of its own family and nowhere else. Loading an SDXL LoRA
    // onto a Flux pipeline fails on the GPU after a multi-GB download, so it is a 400.
    if (catalogEntry.family !== target.family) {
      throw badRequest(
        "CHECKPOINT_FAMILY_MISMATCH",
        `${catalogEntry.display} is a ${catalogEntry.family} checkpoint and this LoRA is ${target.family} — a LoRA only loads onto its own family.`,
      );
    }

    const endpointId = await runpodEndpoints.forKind("preview");

    const batch = await previewBatchesRepo.insert({
      workflowId,
      targetId: target.id,
      // `checkpoint_id` is recorded whether or not it was overridden, so a stored batch
      // says what it rendered on without re-deriving it from the target.
      request: {
        renders,
        run_id: run.id,
        checkpoint_id: catalogEntry.id,
        ...(file.epoch && !file.final ? { epoch: file.epoch } : {}),
        ...(description ? { description } : {}),
      },
    });
    const job = await jobsRepo.insert({
      type: "preview",
      workflowId,
      subjectId: batch.id,
      webhookSecret: randomSecret(),
      progressSecret: randomSecret(),
    });

    // The catalog URL as-is: the Civitai token is spliced onto the copy that goes to
    // RunPod, never onto the one persisted as the job payload
    // (../../training/service/authorise-checkpoint-download.js).
    const prefix = buildPreviewUploadPrefix({ workflowId, batchId: batch.id });
    const localUpload = uploadTokenPort.mintJobToken?.({ jobId: job.id, prefix }) ?? null;

    const input = buildPreviewInput({
      family: target.family,
      baseCheckpoint: baseCheckpointOf(catalogEntry),
      loraUrl: storagePort.url(file.pathname, { signed: true }),
      renders,
      prefix,
      callbacks: {
        ...buildUploadCallbacks(env.APP_BASE_URL, job, localUpload),
        progressUrl: buildProgressUrl(env.APP_BASE_URL, job),
        progressSecret: job.progressSecret,
      },
    });

    try {
      const submission = await runpodPort.submit(
        endpointId,
        await authoriseCheckpointDownload(input),
        buildRunpodWebhookUrl(env.APP_BASE_URL, job),
        { policy: RUNPOD_JOB_POLICIES.preview },
      );
      const status = toJobStatus(submission.status) ?? "queued";
      await jobsRepo.update(job.id, {
        payload: { endpointId, input },
        runpodRequestId: submission.id,
        status,
      });
      return previewBatchesRepo.update(batch.id, { status, jobId: job.id });
    } catch (cause) {
      if (isRunpodSubmitOutcomeUnknown(cause)) {
        await jobsRepo.update(job.id, {
          payload: {
            endpointId,
            input,
            policy: RUNPOD_JOB_POLICIES.preview,
            submissionOutcome: "unknown",
          },
          status: "queued",
          error: cause.message,
        });
        return previewBatchesRepo.update(batch.id, { status: "queued", jobId: job.id });
      }
      await jobsRepo.update(job.id, {
        payload: { endpointId, input },
        status: "failed",
        error: cause.message,
      });
      await previewBatchesRepo.update(batch.id, { status: "failed", jobId: job.id });
      if (isRunpodPoolRefusal(cause)) throw cause;
      throw badGateway("PREVIEW_SUBMIT_FAILED", `The preview job could not be submitted: ${cause.message}`);
    }
  };
}
