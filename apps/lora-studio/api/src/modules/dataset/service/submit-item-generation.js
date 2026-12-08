import { badGateway } from "../../../shared/utils/errors.js";
import {
  buildProgressUrl,
  buildRunpodWebhookUrl,
  buildUploadCallbacks,
} from "../../../shared/utils/job-callbacks.js";
import { randomSecret } from "../../../shared/utils/secrets.js";
import { paramsFromSettings } from "../../training/domain/training-params.js";
import {
  isRunpodPoolRefusal,
  isRunpodSubmitOutcomeUnknown,
  RUNPOD_JOB_POLICIES,
  toJobStatus,
} from "../../runpod/domain/runpod-port.js";
import {
  buildItemOutputName,
  buildItemUploadPrefix,
  buildQwenEditInput,
  EXTRA_IDENTITY_REFERENCES,
} from "../domain/qwen-edit-job.js";

/**
 * The one place a `dataset_item` job is created and fanned out to the qwen-image-edit
 * endpoint — shared by expand (../service/expand-workflow.js) and regenerate
 * (../service/regenerate-item.js) so both send byte-identical contracts.
 *
 * The job row is written before the submission so a request id always has somewhere to
 * land. A definite rejection closes it; a lost response leaves it queued for the signed
 * webhook that may still arrive (apps/lora-studio/api/CLAUDE.md "Unclear outcomes").
 */
export function makeSubmitItemGeneration({
  env,
  jobsRepo,
  datasetItemsRepo,
  settingsRepo,
  referencesRepo,
  workflowsRepo,
  storagePort,
  runpodPort,
  runpodEndpoints,
  uploadTokenPort,
}) {
  return async function submitItemGeneration({
    workflowId,
    item,
    sourceLocator,
    instruction,
    versionNumber,
    advanced = {},
  }) {
    const [endpointId, settings, workflow] = await Promise.all([
      runpodEndpoints.forKind("qwen_edit"),
      settingsRepo.find(),
      workflowsRepo.findById(workflowId),
    ]);
    const { resolution } = paramsFromSettings(workflow?.family ?? "sdxl", settings?.defaults);

    const job = await jobsRepo.insert({
      type: "dataset_item",
      workflowId,
      subjectId: item.id,
      webhookSecret: randomSecret(),
      progressSecret: randomSecret(),
    });

    const prefix = buildItemUploadPrefix({ workflowId, slotSegment: item.slotId ?? item.id });
    const referenceImageUrls = referencesRepo
      ? (await referencesRepo.listByWorkflow(workflowId))
          .filter((reference) => reference.pathname !== sourceLocator)
          .slice(0, EXTRA_IDENTITY_REFERENCES)
          .map((reference) => storagePort.url(reference.pathname, { signed: true }))
      : [];
    // Non-null only where files are stored locally, which is what puts the pre-minted
    // token and `api_url` on the input instead of the token_url exchange
    // (../../storage/domain/upload-token-port.js).
    const localUpload = uploadTokenPort.mintJobToken?.({ jobId: job.id, prefix }) ?? null;

    const input = buildQwenEditInput({
      sourceImageUrl: storagePort.url(sourceLocator, { signed: true }),
      referenceImageUrls,
      instruction,
      prefix,
      outputName: buildItemOutputName(versionNumber),
      resolution,
      defaults: settings?.defaults ?? {},
      advanced,
      callbacks: {
        ...buildUploadCallbacks(env.APP_BASE_URL, job, localUpload),
        progressUrl: buildProgressUrl(env.APP_BASE_URL, job),
        progressSecret: job.progressSecret,
      },
    });

    try {
      const submission = await runpodPort.submit(
        endpointId,
        input,
        buildRunpodWebhookUrl(env.APP_BASE_URL, job),
        { policy: RUNPOD_JOB_POLICIES.qwen_edit },
      );
      return jobsRepo.update(job.id, {
        payload: { endpointId, input },
        runpodRequestId: submission.id,
        // RunPod's own word for where the request landed, not an assumption of ours.
        status: toJobStatus(submission.status) ?? "queued",
      });
    } catch (cause) {
      if (isRunpodSubmitOutcomeUnknown(cause)) {
        return jobsRepo.update(job.id, {
          payload: {
            endpointId,
            input,
            policy: RUNPOD_JOB_POLICIES.qwen_edit,
            submissionOutcome: "unknown",
          },
          status: "queued",
          error: cause.message,
        });
      }
      await jobsRepo.update(job.id, {
        payload: { endpointId, input },
        status: "failed",
        error: cause.message,
      });
      await datasetItemsRepo.update(item.id, { status: "failed", error: cause.message });
      if (isRunpodPoolRefusal(cause)) throw cause;
      throw badGateway("ITEM_SUBMIT_FAILED", `The generation job could not be submitted: ${cause.message}`);
    }
  };
}
