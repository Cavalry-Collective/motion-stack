import { badRequest, unauthorized } from "../../../shared/utils/errors.js";
import { secretsMatch } from "../../../shared/utils/secrets.js";
import { toJobStatus } from "../../runpod/domain/runpod-port.js";
import { withoutDownloadToken } from "../../training/domain/checkpoints.js";
import { isTerminal } from "../domain/job.js";
import { extractWorkerError, formatWorkerError } from "../domain/webhook.js";

/**
 * POST /internal/v1/webhooks/runpod?job=<id>&secret=<webhook_secret> — the only way a GPU
 * result enters the system. Gated by the job's own webhook secret instead of the session.
 *
 * RunPod retries a webhook up to twice more, and a worker's result must never be applied
 * twice, so the transition is a conditional update inside one transaction: the first
 * delivery claims the job and writes the subject row, later ones find it already terminal
 * and are acknowledged without doing anything (apps/lora-studio/api/CLAUDE.md "Idempotency").
 */
export function makeHandleRunpodWebhook({
  withTransaction,
  jobsRepo,
  datasetItemsRepo,
  itemVersionsRepo,
  runsRepo,
  previewBatchesRepo,
  checkItemFidelity,
  generateItemThumbnail,
  scoreTrainingTest,
  prepareReferenceReplacement,
  referencesRepo,
  storagePort,
}) {
  /** Appends the generated image as a new version and points the item at it. */
  async function applyDatasetItemSuccess(job, output, client) {
    const version = await itemVersionsRepo.insert(
      {
        itemId: job.subjectId,
        pathname: output.pathname,
        seed: output.seed ?? null,
        params: output.params ?? {},
      },
      client,
    );
    await datasetItemsRepo.update(
      job.subjectId,
      { status: "generated", currentVersionId: version.id, clearError: true, clearAutoCaption: true },
      client,
    );
    return version;
  }

  async function applyDatasetItemFailure(job, message, client) {
    await datasetItemsRepo.recordGenerationFailure(job.subjectId, message, client);
  }

  /** Applies each image the batch returned, and answers the versions it wrote, by item. */
  async function applyDatasetBatch(job, output, reason, client) {
    const entries = Array.isArray(output?.items) ? output.items : [];
    const itemIds = job.payload?.itemIds ?? [];
    const byId = new Map(entries.map((entry) => [entry.item_id, entry]));
    const generated = [];
    for (const itemId of itemIds) {
      const entry = byId.get(itemId);
      if (reason || !entry?.pathname) {
        await datasetItemsRepo.recordGenerationFailure(itemId, reason ?? entry?.error?.message ?? "The batch returned no image for this item.", client);
      } else {
        generated.push({ itemId, version: await applyDatasetItemSuccess({ ...job, subjectId: itemId }, entry, client) });
      }
    }
    return generated;
  }

  /**
   * A finished run records the files it produced, plus the samples, metrics and seed that
   * only exist on the output — the Deliver screen reads all three, and `progress` is where
   * they land now that there is no live bar left to show
   * (../../publishing/service/list-deliverables.js).
   */
  async function applyRunSuccess(job, output, client) {
    const testBatch = await recordFinalSamplesAsTestBatch(job, output.test_renders, client);
    await runsRepo.update(
      job.subjectId,
      {
        status: "succeeded",
        files: output.files ?? [],
        progress: {
          pct: 100,
          samples: output.samples ?? [],
          metrics: output.metrics ?? {},
          seed: output.seed ?? null,
        },
      },
      client,
    );
    return testBatch;
  }

  /**
   * The trainer renders the post-training test at each checkpoint it saves; those images
   * become the run's first Review batch, so Review has results the moment the run
   * succeeds. Each render keeps its checkpoint's epoch, so Review can compare them.
   * They are the run's own sample files, which Deliver lists, so the batch has no job and
   * a delete leaves the files (../../preview/domain/preview-batch.js ownedRenderFiles).
   */
  async function recordFinalSamplesAsTestBatch(job, testRenders, client) {
    if (!Array.isArray(testRenders) || testRenders.length === 0) return null;
    const run = await runsRepo.findById(job.subjectId, client);
    if (!run) return null;
    // The creator's plain words each prompt was written from, so Train can caption the row.
    const descriptionOf = new Map(
      (job.payload?.training?.testPrompts ?? []).flatMap(({ prompt, description }) => (description ? [[prompt, description]] : [])),
    );
    const batch = await previewBatchesRepo.insert(
      {
        workflowId: job.workflowId,
        targetId: run.targetId,
        request: {
          renders: testRenders.map(({ prompt, seed, lora_weight, width, height, epoch }) => ({
            prompt,
            seed,
            lora_weight,
            width,
            height,
            ...(epoch ? { epoch } : {}),
            ...(descriptionOf.has(prompt) ? { description: descriptionOf.get(prompt) } : {}),
          })),
          run_id: run.id,
          source: "training",
        },
      },
      client,
    );
    await previewBatchesRepo.update(
      batch.id,
      {
        status: "succeeded",
        results: {
          renders: testRenders.map(({ pathname, seed, lora_weight, epoch }) => ({ pathname, seed, lora_weight, ...(epoch ? { epoch } : {}) })),
        },
      },
      client,
    );
    return batch;
  }

  /**
   * `preview_batches` has no error column, so a failed batch keeps its reason in `results`
   * — the same jsonb the Preview grid already reads, which means one place to look.
   */
  async function applyPreviewFailure(job, message, client) {
    await previewBatchesRepo.update(
      job.subjectId,
      { status: "failed", results: { error: message } },
      client,
    );
  }

  return async function handleRunpodWebhook({ jobId, secret, body }) {
    const job = await jobsRepo.findById(jobId);
    // One answer for "no such job" and "wrong secret" — a caller holding neither learns
    // nothing about which jobs exist.
    if (!job || !secretsMatch(secret, job.webhookSecret)) {
      throw unauthorized("WEBHOOK_NOT_AUTHORISED", "This callback is not authorised.");
    }

    const status = toJobStatus(body.status);
    if (!status) {
      throw badRequest(
        "WEBHOOK_UNKNOWN_STATUS",
        `RunPod reported a status this backend does not recognise: ${body.status}.`,
      );
    }
    // RunPod only calls the webhook on a terminal status; anything else is informational
    // and must not close the job out.
    if (!isTerminal(status)) return { status: job.status, applied: false };

    // A success that carries nothing usable is a failure, not a success
    // (apps/lora-studio/api/CLAUDE.md "Unclear outcomes"). What "usable" means is per job type,
    // because each worker returns a different shape (apps/lora-studio/workers/CONTRACTS.md).
    const missingOutput =
      status === "succeeded" && !body.output?.error && !hasUsableOutput(job.type, body.output);
    const workerError = missingOutput
      ? { code: "invalid_output", message: MISSING_OUTPUT_REASON[job.type] }
      : extractWorkerError(body);

    // Everything below persists the worker's output and serves it back, so the credential
    // the submit path spliced into the checkpoint URL is taken back out first.
    const output = withoutDownloadToken(body.output) ?? null;

    // Escapes the transaction below: the fidelity gate compares pixels and calls
    // Gemini, which must happen after the version is committed, never inside the
    // webhook's transaction. A batch writes one version per image it returned.
    let generatedVersion = null;
    let batchVersions = [];
    // The training test a finished run brought, scored for likeness once it is committed.
    let trainingTest = null;
    // Read and thumbnail the edited photo before the transaction, so a blob fetch does
    // not hold a database connection. A retry of a job already claimed must not prepare
    // again: the row already points at the new photo, and deleting "previous" would
    // delete that photo.
    let preparedReference = null;
    if (!isTerminal(job.status) && !workerError && job.type === "reference_edit" && output?.pathname) {
      preparedReference = await prepareReferenceReplacement(job.subjectId, output.pathname);
    }
    let replacedReference = null;

    const outcome = await withTransaction(async (client) => {
      const claimed = await jobsRepo.transitionIfPending(
        job.id,
        {
          status: workerError ? "failed" : status,
          result: output,
          error: workerError ? formatWorkerError(workerError) : null,
          runpodRequestId: body.id ?? null,
          workerId: typeof body.workerId === "string" && body.workerId ? body.workerId : null,
        },
        client,
      );
      // Already terminal — a retry of a delivery we handled, or a job the user terminated.
      if (!claimed) return { status: job.status, applied: false };

      // A batch carries no subject of its own — the rows it wrote are named by
      // `payload.itemIds` — so it has to pass a guard that otherwise means "this job has
      // nothing to apply its output to".
      if (claimed.subjectId || claimed.type === "dataset_batch") {
        const reason = workerError ? formatWorkerError(workerError) : null;

        if (claimed.type === "dataset_item") {
          if (reason) await applyDatasetItemFailure(claimed, reason, client);
          else generatedVersion = await applyDatasetItemSuccess(claimed, output, client);
        } else if (claimed.type === "dataset_batch") {
          batchVersions = await applyDatasetBatch(claimed, output, reason, client);
        } else if (claimed.type === "train") {
          if (reason) await runsRepo.update(claimed.subjectId, { status: "failed", error: reason }, client);
          else trainingTest = await applyRunSuccess(claimed, output, client);
        } else if (claimed.type === "reference_edit") {
          if (!reason && preparedReference) {
            const updated = await referencesRepo.replaceImage(
              claimed.subjectId,
              { pathname: preparedReference.pathname, thumbnailPathname: preparedReference.thumbnailPathname },
              client,
            );
            if (updated) replacedReference = preparedReference;
          }
        } else if (claimed.type === "preview") {
          if (reason) await applyPreviewFailure(claimed, reason, client);
          else {
            await previewBatchesRepo.update(
              claimed.subjectId,
              { status: "succeeded", results: output },
              client,
            );
          }
        }
      }

      return { status: claimed.status, applied: true };
    });

    // The result is committed and RunPod must be acknowledged whatever these do — a
    // judge outage may cost this version its verdict, and a resize failure its
    // thumbnail, but never its delivery. The gate records its own Gemini failures on
    // the version; these catches only swallow storage/DB faults on each best-effort path.
    if (generatedVersion) {
      await Promise.all([
        checkItemFidelity({ itemId: job.subjectId, versionId: generatedVersion.id }).catch(() => null),
        generateItemThumbnail({ itemId: job.subjectId, versionId: generatedVersion.id }).catch(() => null),
      ]);
    }
    // Every image of a batch is judged as a single image is, so Review can show each
    // tile's likeness. A failing verdict stays on that image.
    await Promise.all(
      batchVersions.map(({ itemId, version }) => checkItemFidelity({ itemId, versionId: version.id }).catch(() => null)),
    );
    if (trainingTest) await scoreTrainingTest({ batchId: trainingTest.id }).catch(() => null);
    // The row now points at the edit. The upload it replaced is unreachable.
    if (outcome.applied && replacedReference) {
      await storagePort.remove(replacedReference.previousPathname).catch(() => null);
      if (replacedReference.previousThumbnail) {
        await storagePort.remove(replacedReference.previousThumbnail).catch(() => null);
      }
    }

    return outcome;
  };
}

// What each worker must have returned for a COMPLETED job to count as a success
// (apps/lora-studio/workers/CONTRACTS.md "Output" for each of the three endpoints).
function hasUsableOutput(type, output) {
  switch (type) {
    case "dataset_item":
    case "reference_edit":
      return Boolean(output?.pathname);
    case "dataset_batch":
      return Array.isArray(output?.items);
    case "train":
      return Array.isArray(output?.files) && output.files.length > 0;
    case "preview":
      return Array.isArray(output?.renders) && output.renders.length > 0;
    default:
      // Job types this backend executes itself (plan, caption, publish) never arrive here.
      return true;
  }
}

const MISSING_OUTPUT_REASON = {
  dataset_item: "The worker returned no output pathname.",
  reference_edit: "The worker returned no output pathname.",
  dataset_batch: "The worker returned no item results.",
  train: "The training job returned no .safetensors files.",
  preview: "The preview job returned no rendered images.",
};
