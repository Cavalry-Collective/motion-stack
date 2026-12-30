import { badGateway, badRequest, conflict, notFound } from "../../../shared/utils/errors.js";
import {
  buildProgressUrl,
  buildRunpodWebhookUrl,
  buildUploadCallbacks,
} from "../../../shared/utils/job-callbacks.js";
import { randomSecret } from "../../../shared/utils/secrets.js";
import { buildQwenEditInput } from "../../dataset/domain/qwen-edit-job.js";
import { paramsFromSettings } from "../../training/domain/training-params.js";
import {
  isRunpodPoolRefusal,
  isRunpodSubmitOutcomeUnknown,
  RUNPOD_JOB_POLICIES,
  toJobStatus,
} from "../../runpod/domain/runpod-port.js";
import { stepsForSourceMode } from "../domain/workflow.js";

const INSTRUCTION_MAX = 500;

/**
 * Whether the reference photos are already the dataset's source. Subject locks them
 * once the LoRA has moved on from the references step (subject-model.ts `images`).
 *
 * @param {{ currentStep: string, sourceMode: string | null }} workflow
 */
export function referencesLocked(workflow) {
  const steps = stepsForSourceMode(workflow.sourceMode);
  const referencesAt = steps.indexOf("references");
  if (referencesAt === -1) return true;
  const step = workflow.currentStep === "source" ? "references" : workflow.currentStep;
  return steps.indexOf(step) > referencesAt;
}

/**
 * Edits one reference photo with Qwen and, when the worker finishes, replaces that
 * photo. The original is not kept. Refused once the photos are in use for a dataset,
 * and refused again while an edit of the same photo is still running.
 *
 * @param {{ env, jobsRepo, referencesRepo, workflowsRepo, settingsRepo, storagePort, runpodPort, runpodEndpoints, uploadTokenPort }} deps
 */
export function makeRefineReference({
  env,
  jobsRepo,
  referencesRepo,
  workflowsRepo,
  settingsRepo,
  storagePort,
  runpodPort,
  runpodEndpoints,
  uploadTokenPort,
}) {
  return async function refineReference(referenceId, { instruction } = {}) {
    const text = typeof instruction === "string" ? instruction.trim() : "";
    if (!text) throw badRequest("REFERENCE_EDIT_EMPTY", "Say what to change.");
    if (text.length > INSTRUCTION_MAX) {
      throw badRequest("REFERENCE_EDIT_TOO_LONG", "Keep the change to 500 characters.");
    }

    const reference = await referencesRepo.findById(referenceId);
    if (!reference) throw notFound("REFERENCE_NOT_FOUND", "That reference was not found.");
    const workflow = await workflowsRepo.findById(reference.workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");
    if (referencesLocked(workflow)) {
      throw conflict("REFERENCE_LOCKED", "This photo is already in use for the dataset.");
    }

    const open = (await jobsRepo.listByWorkflow(workflow.id)).find(
      (job) =>
        job.type === "reference_edit" &&
        job.subjectId === reference.id &&
        (job.status === "queued" || job.status === "running"),
    );
    if (open) throw conflict("REFERENCE_EDIT_IN_PROGRESS", "This photo is already being edited.");

    const [endpointId, settings] = await Promise.all([
      runpodEndpoints.forKind("qwen_edit"),
      settingsRepo.find(),
    ]);
    const { resolution } = paramsFromSettings(workflow.family ?? "sdxl", settings?.defaults);

    const job = await jobsRepo.insert({
      type: "reference_edit",
      workflowId: workflow.id,
      subjectId: reference.id,
      webhookSecret: randomSecret(),
      progressSecret: randomSecret(),
    });

    const prefix = `workflows/${workflow.id}/references`;
    const outputName = `edit-${reference.id}-${Date.now()}.png`;
    const localUpload = uploadTokenPort.mintJobToken?.({ jobId: job.id, prefix }) ?? null;
    const input = buildQwenEditInput({
      sourceImageUrl: storagePort.url(reference.pathname, { signed: true }),
      instruction: text,
      prefix,
      outputName,
      resolution,
      defaults: settings?.defaults ?? {},
      callbacks: {
        ...buildUploadCallbacks(env.APP_BASE_URL, job, localUpload),
        progressUrl: buildProgressUrl(env.APP_BASE_URL, job),
        progressSecret: job.progressSecret,
      },
    });

    try {
      const submission = await runpodPort.submit(endpointId, input, buildRunpodWebhookUrl(env.APP_BASE_URL, job), {
        policy: RUNPOD_JOB_POLICIES.qwen_edit,
      });
      return jobsRepo.update(job.id, {
        payload: { endpointId, input },
        runpodRequestId: submission.id,
        status: toJobStatus(submission.status) ?? "queued",
      });
    } catch (cause) {
      if (isRunpodSubmitOutcomeUnknown(cause)) {
        return jobsRepo.update(job.id, {
          payload: { endpointId, input, policy: RUNPOD_JOB_POLICIES.qwen_edit, submissionOutcome: "unknown" },
          status: "queued",
          error: cause.message,
        });
      }
      await jobsRepo.update(job.id, { payload: { endpointId, input }, status: "failed", error: cause.message });
      if (isRunpodPoolRefusal(cause)) throw cause;
      throw badGateway("REFERENCE_EDIT_FAILED", `The edit could not be submitted: ${cause.message}`);
    }
  };
}
