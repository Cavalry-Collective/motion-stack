import { downscaleToJpeg } from "../../../shared/utils/image-crop.js";
import {
  buildCheckpointLikenessPrompt,
  CHECKPOINT_LIKENESS_SCHEMA,
  likenessByPathname,
} from "../domain/checkpoint-likeness.js";

/** Renders go to the judge at this long edge: enough to read a face, small enough for one call. */
const JUDGE_MAX_DIMENSION = 768;

/**
 * Scores a finished training test (the trainer's renders at every saved checkpoint)
 * against the creator's first reference photo, one Gemini call per checkpoint, and keeps
 * the scores on the batch's `results.likeness`, by render pathname. Train then picks the
 * checkpoint by likeness (web train-results-model.ts `autoPick`).
 *
 * Invoked by the RunPod webhook after the run is committed. Best effort by design: a
 * checkpoint the judge could not score keeps no scores, and Train falls back to its
 * fixed rule, so a judge outage never costs a trained version.
 */
export function makeScoreTrainingTest({ previewBatchesRepo, referencesRepo, storagePort, geminiPort }) {
  async function readForJudge(pathname) {
    const file = await storagePort.read(pathname);
    if (!file) return null;
    const buffer = await downscaleToJpeg(file.buffer, JUDGE_MAX_DIMENSION);
    return buffer ? { buffer, contentType: "image/jpeg" } : null;
  }

  async function scoreCheckpoint(reference, renders) {
    const images = [];
    const keyed = [];
    for (const render of renders) {
      const image = await readForJudge(render.pathname);
      if (!image) continue;
      const key = `C${keyed.length + 1}`;
      images.push({ key, ...image });
      keyed.push({ key, ...render });
    }
    if (keyed.length === 0) return {};
    try {
      const answer = await geminiPort.generateJson(buildCheckpointLikenessPrompt({ renders: keyed }), CHECKPOINT_LIKENESS_SCHEMA, {
        images: [{ key: "REFERENCE", ...reference }, ...images],
      });
      return likenessByPathname({ answer, renders: keyed });
    } catch {
      return {};
    }
  }

  return async function scoreTrainingTest({ batchId }) {
    const batch = await previewBatchesRepo.findById(batchId);
    const results = batch?.results?.renders ?? [];
    if (!batch || results.length === 0) return null;
    const [first] = await referencesRepo.listByWorkflow(batch.workflowId);
    if (!first) return null;
    const reference = await readForJudge(first.pathname);
    if (!reference) return null;

    // Results line up with the request by position, which holds each render's epoch.
    const byEpoch = new Map();
    results.forEach((result, index) => {
      const epoch = result.epoch ?? batch.request.renders?.[index]?.epoch;
      const weight = result.lora_weight ?? batch.request.renders?.[index]?.lora_weight;
      if (!epoch || typeof weight !== "number") return;
      byEpoch.set(epoch, [...(byEpoch.get(epoch) ?? []), { pathname: result.pathname, epoch, weight }]);
    });

    const scored = await Promise.all([...byEpoch.values()].map((renders) => scoreCheckpoint(reference, renders)));
    const likeness = Object.assign({}, ...scored);
    if (Object.keys(likeness).length === 0) return null;
    return previewBatchesRepo.setLikeness(batchId, likeness);
  };
}
