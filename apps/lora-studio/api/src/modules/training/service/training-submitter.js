import { badGateway } from "../../../shared/utils/errors.js";
import {
  buildProgressUrl,
  buildRunpodWebhookUrl,
  buildUploadCallbacks,
} from "../../../shared/utils/job-callbacks.js";
import { randomSecret } from "../../../shared/utils/secrets.js";
import { isRunpodPoolRefusal, isRunpodSubmitOutcomeUnknown, RUNPOD_JOB_POLICIES, toJobStatus } from "../../runpod/domain/runpod-port.js";
import { buildRunUploadPrefix } from "../domain/dataset-zip.js";
import { buildTrainInput, rebindTrainInput } from "../domain/train-job.js";
import { baseCheckpointOf } from "../domain/checkpoints.js";

/**
 * The one place a `train` job is created and fanned out to the lora-train endpoint —
 * shared by the initial train call (./start-training.js) and by requeue
 * (./manage-runs.js), so both send byte-identical contracts. Mirrors
 * ../../dataset/service/submit-item-generation.js, which does the same for dataset items.
 *
 * The run and its job row are written before the submission so a request id always has
 * somewhere to land. A definite rejection closes them; a lost response leaves them open
 * for the signed webhook that may still arrive (apps/lora-studio/api/CLAUDE.md "Unclear outcomes").
 *
 * The input built here is the one that is persisted, and it carries the catalog checkpoint
 * URL as-is. The Civitai token is spliced on in `dispatch`, onto the copy that goes to
 * RunPod and nothing else (./authorise-checkpoint-download.js) — which is what lets a
 * requeue replay the stored payload and still authorise with the *current* token.
 */
export function makeTrainingSubmitter({
  env,
  jobsRepo,
  runsRepo,
  storagePort,
  runpodPort,
  runpodEndpoints,
  authoriseCheckpointDownload,
  checkpointsRepo,
  uploadTokenPort,
}) {
  /**
   * `record` is what the train call knows beside the input — the dataset's fingerprint and
   * size, the photo repeats, the retrain reason and the test prompts' words. It is stored
   * on the job, so the next version can compare against this one.
   *
   * @param {{ workflowId: string, target: object, workflow: object, datasetLocator: string, imageCount: number, seed?: number, finalSamples?: object[] | null, record?: object | null }} input
   */
  async function submit({ workflowId, target, workflow, datasetLocator, imageCount, seed, finalSamples = null, record = null }) {
    const endpointId = await runpodEndpoints.forKind("lora_train");

    const catalogEntry = await checkpointsRepo.findById(target.checkpointId);
    if (!catalogEntry) {
      throw badGateway(
        "CHECKPOINT_UNKNOWN",
        `Target ${target.id} names checkpoint "${target.checkpointId}", which is no longer in the catalogue.`,
      );
    }

    const run = await runsRepo.insert({ targetId: target.id });
    const job = await jobsRepo.insert({
      type: "train",
      workflowId,
      subjectId: run.id,
      webhookSecret: randomSecret(),
      progressSecret: randomSecret(),
    });

    const prefix = buildRunUploadPrefix({ workflowId, runId: run.id });
    const input = buildTrainInput({
      datasetZipUrl: storagePort.url(datasetLocator, { signed: true }),
      family: target.family,
      baseCheckpoint: baseCheckpointOf(catalogEntry),
      triggerWord: workflow.triggerWord,
      outputName: target.outputName,
      params: target.params,
      prefix,
      seed,
      finalSamples,
      imageCount,
      callbacks: callbacksFor(job, prefix),
    });

    return dispatch({ endpointId, input, job, run, record });
  }

  /** Requeue replays the previous job's recorded input against a fresh run. */
  async function resubmit({ workflowId, target, previousInput, previousRecord = null }) {
    const endpointId = await runpodEndpoints.forKind("lora_train");

    const run = await runsRepo.insert({ targetId: target.id });
    const job = await jobsRepo.insert({
      type: "train",
      workflowId,
      subjectId: run.id,
      webhookSecret: randomSecret(),
      progressSecret: randomSecret(),
    });

    const prefix = buildRunUploadPrefix({ workflowId, runId: run.id });
    const input = rebindTrainInput(previousInput, { prefix, callbacks: callbacksFor(job, prefix) });

    return dispatch({ endpointId, input, job, run, record: previousRecord });
  }

  /**
   * The local token is non-null only where files are stored locally, which is what puts a
   * pre-minted token and `api_url` on the input instead of the token_url exchange
   * (../../storage/domain/upload-token-port.js). It is prefix-scoped, so one token covers
   * every checkpoint and sample a run writes.
   */
  function callbacksFor(job, prefix) {
    return {
      ...buildUploadCallbacks(env.APP_BASE_URL, job, uploadTokenPort.mintJobToken?.({ jobId: job.id, prefix }) ?? null),
      progressUrl: buildProgressUrl(env.APP_BASE_URL, job),
      progressSecret: job.progressSecret,
    };
  }

  async function dispatch({ endpointId, input, job, run, record }) {
    const training = record ? { training: record } : {};
    try {
      const submission = await runpodPort.submit(
        endpointId,
        await authoriseCheckpointDownload(input),
        buildRunpodWebhookUrl(env.APP_BASE_URL, job),
        { policy: RUNPOD_JOB_POLICIES.lora_train },
      );
      const status = toJobStatus(submission.status) ?? "queued";
      await jobsRepo.update(job.id, {
        payload: { endpointId, input, ...training },
        runpodRequestId: submission.id,
        status,
      });
      return runsRepo.update(run.id, { status, jobId: job.id });
    } catch (cause) {
      if (isRunpodSubmitOutcomeUnknown(cause)) {
        await jobsRepo.update(job.id, {
          payload: {
            endpointId,
            input,
            ...training,
            policy: RUNPOD_JOB_POLICIES.lora_train,
            submissionOutcome: "unknown",
          },
          status: "queued",
          error: cause.message,
        });
        return runsRepo.update(run.id, { status: "queued", jobId: job.id });
      }
      await jobsRepo.update(job.id, {
        payload: { endpointId, input, ...training },
        status: "failed",
        error: cause.message,
      });
      await runsRepo.update(run.id, { status: "failed", error: cause.message, jobId: job.id });
      if (isRunpodPoolRefusal(cause)) throw cause;
      throw badGateway("TRAIN_SUBMIT_FAILED", `The training job could not be submitted: ${cause.message}`);
    }
  }

  return { submit, resubmit };
}
