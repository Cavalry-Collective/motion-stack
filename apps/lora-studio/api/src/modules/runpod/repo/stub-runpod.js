// The test-mode RunpodPort adapter (../domain/runpod-port.js): no network, no spend, no
// GPU. It records every submission so a test can assert the exact worker input it would
// have sent, and completes jobs *manually* — the wizard's asynchrony is real, so the
// suite drives the webhook route itself rather than having the stub secretly short-circuit
// it (add-ons/test-mode/README.md "Stub the side effect, don't skip the flow").

import { UPLOAD_KIND } from "../../storage/domain/upload-token-port.js";

// A 1x1 PNG. Enough to prove the bytes travelled through the storage port and came back
// out of GET /internal/v1/files/*, without shipping a fixture image in the repo.
const PLACEHOLDER_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

// A "trained LoRA": not a real safetensors, just the header bytes plus enough content for
// a download link to resolve to something. Nothing local ever loads it.
const PLACEHOLDER_SAFETENSORS = Buffer.from('8\0\0\0\0\0\0\0{"__metadata__":{"stub":"1"}}  ', "utf8");

// Submissions get consecutive seeds so two versions of the same item are distinguishable
// in an assertion, and a rerun of the same suite produces the same numbers.
const FIRST_STUB_SEED = 900000;

/**
 * @param {{ storagePort: import('../../storage/domain/storage-port.js').StoragePort }} deps
 */
export function makeStubRunpod({ storagePort }) {
  /** @type {{ id: string, endpointId: string, input: object, webhookUrl: string | null, status: string, seed: number, output?: unknown }[]} */
  const submissions = [];

  const find = (requestId) => submissions.find((submission) => submission.id === requestId);

  /** `qwen-image-edit` — one edited image. */
  async function completeEdit({ input, seed }) {
    const { upload, output_name: outputName, ...params } = input;
    const stored = await storagePort.put({
      pathname: `${upload.prefix}/${outputName}`,
      buffer: PLACEHOLDER_PNG,
      contentType: "image/png",
    });
    return {
      pathname: stored.locator,
      seed,
      width: params.width,
      height: params.height,
      timings: { load_s: 0, infer_s: 0 },
      params: { ...params, seed, output_name: outputName },
    };
  }

  /**
   * `qwen-image-edit` given a batch: the same worker, run once per entry, answering with
   * the `items` array the batch webhook path reads (jobs/service/handle-runpod-webhook.js
   * `applyDatasetBatch`). Each result carries back the `item_id` it was submitted with,
   * because a batch output is matched to rows by id and never by position.
   */
  async function completeBatch(submission) {
    const items = [];
    for (const [index, entry] of submission.input.items.entries()) {
      const result = await completeEdit({ input: entry, seed: submission.seed + index });
      items.push({ ...result, item_id: entry.item_id });
    }
    return { items };
  }

  /**
   * `lora-train` — the intermediate saves the params ask for, then the final one, each a
   * dummy `.safetensors` so the Deliver screen's download links resolve to real bytes.
   */
  async function completeTrain({ input, seed }) {
    const { upload, output_name: outputName, params = {} } = input;
    const epochs = params.epochs ?? 1;
    const saveEvery = params.save_every ?? epochs;

    const files = [];
    for (let epoch = saveEvery; epoch < epochs; epoch += saveEvery) {
      const stored = await storagePort.put({
        pathname: `${upload.prefix}/${outputName}_${String(epoch).padStart(9, "0")}.safetensors`,
        buffer: PLACEHOLDER_SAFETENSORS,
        contentType: "application/octet-stream",
      });
      files.push({ pathname: stored.locator, epoch, final: false });
    }
    const finalStored = await storagePort.put({
      pathname: `${upload.prefix}/${outputName}.safetensors`,
      buffer: PLACEHOLDER_SAFETENSORS,
      contentType: "application/octet-stream",
    });
    files.push({ pathname: finalStored.locator, epoch: epochs, final: true });

    // The trainer's test renders, one per requested render at each checkpoint when asked
    // for every checkpoint, else only at the last (CONTRACTS.md "final_samples").
    const testRenders = [];
    const sampledEpochs = input.final_samples?.every_checkpoint ? files.map((file) => file.epoch) : [epochs];
    for (const epoch of sampledEpochs) {
      for (const [index, render] of (input.final_samples?.renders ?? []).entries()) {
        const stored = await storagePort.put({
          pathname: `${upload.prefix}/samples/epoch${epoch}_${index}.png`,
          buffer: PLACEHOLDER_PNG,
          contentType: "image/png",
        });
        const resolution = params.resolution ?? 1024;
        testRenders.push({
          pathname: stored.locator,
          prompt: render.prompt,
          seed: render.seed ?? seed,
          lora_weight: render.lora_weight,
          width: render.width ?? resolution,
          height: render.height ?? resolution,
          epoch,
        });
      }
    }

    return {
      files,
      samples: testRenders.map((render) => render.pathname),
      test_renders: testRenders,
      metrics: { final_loss: 0.081, wall_s: 60 },
      seed,
      params: { ...params, family: input.family },
    };
  }

  /** `preview-render` — one placeholder image per requested render. */
  async function completePreview({ input, seed }) {
    const { upload, renders } = input;

    const results = [];
    for (const [index, render] of renders.entries()) {
      const stored = await storagePort.put({
        pathname: `${upload.prefix}/render_${String(index + 1).padStart(2, "0")}.png`,
        buffer: PLACEHOLDER_PNG,
        contentType: "image/png",
      });
      results.push({
        pathname: stored.locator,
        seed: render.seed ?? seed + index,
        lora_weight: render.lora_weight,
      });
    }

    return { renders: results, timings: { load_s: 0, render_s: 0 }, params: { family: input.family } };
  }

  return {
    submissions,

    async submit(endpointId, input, webhookUrl = null) {
      const submission = {
        id: `stub-${submissions.length + 1}`,
        endpointId,
        input,
        webhookUrl,
        status: "IN_QUEUE",
        seed: input.seed ?? FIRST_STUB_SEED + submissions.length,
      };
      submissions.push(submission);
      return { id: submission.id, status: submission.status };
    },

    async status(endpointId, requestId) {
      const submission = find(requestId);
      if (!submission) return { id: requestId, status: "FAILED" };
      // Match RunPod's /status envelope: terminal jobs include the worker output so a
      // missed webhook can still be applied by reconciling against this GET.
      return {
        id: requestId,
        status: submission.status,
        ...(submission.output !== undefined ? { output: submission.output } : {}),
      };
    },

    async cancel(endpointId, requestId) {
      const submission = find(requestId);
      if (submission) submission.status = "CANCELLED";
      return { id: requestId, status: "CANCELLED" };
    },

    // No workers exist locally, so there is nothing to stall — a worker is always
    // "available" (../service/endpoint-ids.js never fails a test suite over to a
    // endpoint id that test-mode has no stub behaviour for).
    async health() {
      return { jobs: { inQueue: 0 }, workers: { running: 1 } };
    },

    /**
     * Does locally what a worker does remotely: writes the output file(s) and hands back
     * the body RunPod would POST to the webhook. Workers do not exist locally, so files go
     * through the storage port directly rather than through the Blob client-upload token
     * exchange the real worker uses (apps/lora-studio/workers/CONTRACTS.md "Files out").
     *
     * Which of the three workers to play is read off the submitted input — the endpoint id
     * is a deployment value a test would otherwise have to know, while the input's own
     * required fields already name the contract it belongs to.
     *
     * @param {string} requestId
     */
    async completeAsWorker(requestId) {
      const submission = find(requestId);
      if (!submission) throw new Error(`no stub RunPod submission with id ${requestId}`);

      // A batch carries no top-level upload — each entry has its own — so the kind is
      // checked per entry below, on the same field, rather than skipped.
      const batched = Array.isArray(submission.input.items);
      const uploads = batched
        ? submission.input.items.map((entry) => entry.upload)
        : [submission.input.upload];
      for (const upload of uploads) {
        if (upload?.kind !== UPLOAD_KIND) {
          throw new Error(`stub worker cannot handle upload kind ${upload?.kind}`);
        }
      }

      const output = batched
        ? await completeBatch(submission)
        : submission.input.dataset_zip_url
          ? await completeTrain(submission)
          : submission.input.lora_url
            ? await completePreview(submission)
            : await completeEdit(submission);

      submission.status = "COMPLETED";
      submission.output = output;
      return { id: requestId, status: "COMPLETED", output };
    },

    /**
     * The other half of the same affordance: the body RunPod POSTs when the worker
     * returned an error object instead of an output (apps/lora-studio/workers/CONTRACTS.md "Errors").
     *
     * @param {string} requestId
     * @param {{ code?: string, message?: string }} [error]
     */
    async failAsWorker(requestId, { code = "inference_failed", message = "CUDA out of memory" } = {}) {
      const submission = find(requestId);
      if (!submission) throw new Error(`no stub RunPod submission with id ${requestId}`);
      const output = { error: { code, message } };
      submission.status = "COMPLETED";
      submission.output = output;
      return { id: requestId, status: "COMPLETED", output };
    },
  };
}
