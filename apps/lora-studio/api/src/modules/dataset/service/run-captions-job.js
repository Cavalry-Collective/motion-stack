import { chunk } from "../../../shared/utils/collections.js";
import { notFound } from "../../../shared/utils/errors.js";
import { randomSecret } from "../../../shared/utils/secrets.js";
import {
  buildCaptionPrompt,
  captionTypeGuidance,
  composeCaption,
  ITEM_CAPTION_SCHEMA,
  needsGemini,
} from "../domain/captions.js";

const CHUNK_SIZE = 5;

function selectCandidates(items, { scope, overwriteEdited }) {
  return items.filter((item) => {
    // A caption describes the image, so an item with none yet waits for its render: one
    // captioned from its instruction would keep that caption after a retry renders it.
    if (!item.currentVersionId) return false;
    if (scope === "missing" && item.caption) return false;
    if (item.captionEdited && !overwriteEdited) return false;
    return true;
  });
}

/**
 * The item's current version as a Gemini image part, or null when there is nothing to
 * look at — an item whose generation failed never got a version, and a version whose
 * bytes have gone missing is not worth failing an otherwise-captionable batch over.
 */
async function readItemImage(item, { itemVersionsRepo, storagePort }) {
  if (!item.currentVersionId || !itemVersionsRepo || !storagePort) return null;
  const version = await itemVersionsRepo.findById(item.currentVersionId);
  if (!version) return null;
  const image = await storagePort.read(version.pathname);
  return image ? { key: "IMAGE", ...image } : null;
}

async function captionOne({
  item,
  workflow,
  style,
  typeGuidance,
  defaults,
  geminiPort,
  itemVersionsRepo,
  storagePort,
}) {
  if (!needsGemini(style)) {
    return composeCaption({ triggerWord: workflow.triggerWord, style });
  }
  // The workflow's own family decides the caption form — an SDXL LoRA learns from tags, a
  // Flux one from prose. Chosen at Start so it is settled long before here
  // (specs/005-choose-training-family). A workflow from before that step existed has none
  // recorded; those keep the prose they were captioned with.
  const family = workflow.family ?? "flux";
  const image = await readItemImage(item, { itemVersionsRepo, storagePort });
  const prompt = buildCaptionPrompt({
    item,
    family,
    type: workflow.type,
    typeGuidance,
    defaults,
    hasImage: image !== null,
  });
  // The fast tier reads an image at least as well as the reasoning one here and is
  // quicker: measured over three real dataset images, 1.6-2.0s against 2.3-2.7s, and it
  // returned denser tags (12 vs 6, 10 vs 4) — which for an SDXL LoRA, learning from tags,
  // is the better caption. Speed matters beyond comfort: a whole dataset is captioned
  // inside one request, and that request timing out is what orphans a caption job.
  const { description, tags } = await geminiPort.generateJson(prompt, ITEM_CAPTION_SCHEMA, {
    images: image ? [image] : [],
    tier: "fast",
  });
  return {
    caption: composeCaption({ triggerWord: workflow.triggerWord, description, tags, family, style }),
    tags,
  };
}

/**
 * POST /workflows/:id/captions — a backend-executed `caption` job, run to completion
 * in-process within the request (Vercel serverless "finish all work inside the
 * request" rule — stacks/vercel-csr/backend.md), processing candidates in small chunks so
 * the job row's progress is meaningful if it's polled mid-run, and one item's failure
 * never aborts the rest (specs/002-wrapper-api/spec.md "chunk B scope").
 */
export function makeRunCaptionsJob({
  workflowsRepo,
  datasetItemsRepo,
  itemVersionsRepo,
  jobsRepo,
  geminiPort,
  settingsRepo,
  storagePort,
}) {
  return async function runCaptionsJob(workflowId, { style, scope, overwrite_edited: overwriteEdited }) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    const settings = await settingsRepo.find();
    const defaults = settings?.defaults ?? {};
    const typeGuidance = captionTypeGuidance({
      type: workflow.type,
      defaults,
    });

    const allItems = await datasetItemsRepo.listByWorkflow(workflowId);
    const candidates = selectCandidates(allItems, { scope, overwriteEdited });

    const job = await jobsRepo.insert({
      type: "caption",
      workflowId,
      payload: { style, scope, overwrite_edited: overwriteEdited, candidateCount: candidates.length },
      webhookSecret: randomSecret(),
      progressSecret: randomSecret(),
    });
    await jobsRepo.update(job.id, { status: "running" });

    let completed = 0;
    const errors = [];

    for (const batch of chunk(candidates, CHUNK_SIZE)) {
      for (const item of batch) {
        try {
          const result = await captionOne({
            item,
            workflow,
            style,
            typeGuidance,
            defaults,
            geminiPort,
            itemVersionsRepo,
            storagePort,
          });
          const isPlainCaption = typeof result === "string";
          await datasetItemsRepo.update(item.id, {
            caption: isPlainCaption ? result || "" : result.caption,
            tags: isPlainCaption ? [] : result.tags,
            captionEdited: false,
          });
        } catch (error) {
          errors.push({ itemId: item.id, message: error.message });
        }
        completed += 1;
      }
      await jobsRepo.update(job.id, { progress: { completed, total: candidates.length, errors } });
    }

    const succeededCount = completed - errors.length;
    return jobsRepo.update(job.id, {
      status: errors.length === 0 || succeededCount > 0 ? "succeeded" : "failed",
      progress: { completed, total: candidates.length, errors },
      result: { captioned: succeededCount, skipped: allItems.length - candidates.length },
      error: errors.length ? `${errors.length} item(s) failed to caption.` : null,
    });
  };
}
