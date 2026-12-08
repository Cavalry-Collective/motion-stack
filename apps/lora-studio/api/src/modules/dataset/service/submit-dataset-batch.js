import { badGateway } from "../../../shared/utils/errors.js";
import { buildProgressUrl, buildRunpodWebhookUrl, buildUploadCallbacks } from "../../../shared/utils/job-callbacks.js";
import { randomSecret } from "../../../shared/utils/secrets.js";
import { isRunpodPoolRefusal, isRunpodSubmitOutcomeUnknown, RUNPOD_JOB_POLICIES, toJobStatus } from "../../runpod/domain/runpod-port.js";
import { paramsFromSettings } from "../../training/domain/training-params.js";
import { buildItemOutputName, buildItemUploadPrefix, buildQwenEditInput, EXTRA_IDENTITY_REFERENCES } from "../domain/qwen-edit-job.js";

/** Submit the initial expansion as one sequential worker job. Individual Review refines
 * deliberately continue to use submit-item-generation. */
export function makeSubmitDatasetBatch({ env, jobsRepo, datasetItemsRepo, settingsRepo, referencesRepo, workflowsRepo, storagePort, runpodPort, runpodEndpoints, uploadTokenPort }) {
  return async function submitDatasetBatch({ workflowId, entries }) {
    const [endpointId, settings, workflow] = await Promise.all([runpodEndpoints.forKind("qwen_edit"), settingsRepo.find(), workflowsRepo.findById(workflowId)]);
    const { resolution } = paramsFromSettings(workflow?.family ?? "sdxl", settings?.defaults);
    const job = await jobsRepo.insert({ type: "dataset_batch", workflowId, webhookSecret: randomSecret(), progressSecret: randomSecret() });
    // One prefix for the whole batch: a single worker writes every item in the run, so the
    // token it is handed has to span them. Recorded on the payload because the upload
    // guard (../../jobs/service/mint-upload-token.js) has no other way to learn the scope.
    const uploadPrefix = `workflows/${workflowId}/items`;
    const localUpload = uploadTokenPort.mintJobToken?.({ jobId: job.id, prefix: uploadPrefix }) ?? null;
    const callbacks = { ...buildUploadCallbacks(env.APP_BASE_URL, job, localUpload), progressUrl: buildProgressUrl(env.APP_BASE_URL, job), progressSecret: job.progressSecret };
    const allReferences = await referencesRepo.listByWorkflow(workflowId);
    const input = {
      items: entries.map(({ item, reference }) => buildQwenEditInput({
        sourceImageUrl: storagePort.url(reference.pathname, { signed: true }),
        referenceImageUrls: allReferences.filter((other) => other.id !== reference.id).slice(0, EXTRA_IDENTITY_REFERENCES).map((other) => storagePort.url(other.pathname, { signed: true })),
        instruction: item.instruction,
        prefix: buildItemUploadPrefix({ workflowId, slotSegment: item.slotId ?? item.id }),
        outputName: buildItemOutputName(1),
        resolution,
        defaults: settings?.defaults ?? {},
        callbacks,
      })).map((value, index) => ({ ...value, item_id: entries[index].item.id })),
    };
    input.progress_url = callbacks.progressUrl;
    input.progress_secret = callbacks.progressSecret;
    try {
      const submission = await runpodPort.submit(
        endpointId,
        input,
        buildRunpodWebhookUrl(env.APP_BASE_URL, job),
        { policy: RUNPOD_JOB_POLICIES.dataset_batch },
      );
      return jobsRepo.update(job.id, { payload: { endpointId, uploadPrefix, itemIds: entries.map(({ item }) => item.id), input }, runpodRequestId: submission.id, status: toJobStatus(submission.status) ?? "queued" });
    } catch (cause) {
      if (isRunpodSubmitOutcomeUnknown(cause)) {
        return jobsRepo.update(job.id, {
          payload: {
            endpointId,
            uploadPrefix,
            itemIds: entries.map(({ item }) => item.id),
            input,
            policy: RUNPOD_JOB_POLICIES.dataset_batch,
            submissionOutcome: "unknown",
          },
          status: "queued",
          error: cause.message,
        });
      }
      await jobsRepo.update(job.id, { payload: { endpointId, uploadPrefix, itemIds: entries.map(({ item }) => item.id) }, status: "failed", error: cause.message });
      await Promise.all(entries.map(({ item }) => datasetItemsRepo.update(item.id, { status: "failed", error: cause.message })));
      if (isRunpodPoolRefusal(cause)) throw cause;
      throw badGateway("BATCH_SUBMIT_FAILED", `The dataset expansion job could not be submitted: ${cause.message}`);
    }
  };
}
