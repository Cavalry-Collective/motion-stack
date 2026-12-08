import { buildFidelityPrompt, FIDELITY_SCHEMA, judgeFidelity } from "../domain/fidelity.js";

/**
 * Scores one freshly generated item version against its source reference (identity,
 * skin texture, physique, style — ../domain/fidelity.js) and persists the verdict on
 * the version. A first-attempt failure is resubmitted once with a fresh seed; anything
 * after that keeps its failing verdict for Review to flag, so the gate can never loop
 * GPU spend.
 *
 * Invoked by the RunPod webhook after the generated version is committed
 * (../../jobs/service/handle-runpod-webhook.js). Best effort by design: a judge that is
 * down must never lose a generated image, so a Gemini failure is recorded on the
 * version as `{ error }` instead of propagating.
 */
export function makeCheckItemFidelity({
  datasetItemsRepo,
  itemVersionsRepo,
  referencesRepo,
  storagePort,
  settingsRepo,
  geminiPort,
  submitItemGeneration,
}) {
  return async function checkItemFidelity({ itemId, versionId }) {
    const item = await datasetItemsRepo.findById(itemId);
    // Upload-mode items have no reference: they ARE the ground truth, nothing to gate.
    if (!item?.sourceReferenceId) return null;
    const version = await itemVersionsRepo.findById(versionId);
    if (!version) return null;
    const reference = await referencesRepo.findById(item.sourceReferenceId);
    if (!reference) return null;

    const [referenceImage, candidateImage] = await Promise.all([
      storagePort.read(reference.pathname),
      storagePort.read(version.pathname),
    ]);
    if (!referenceImage || !candidateImage) return null;

    const settings = await settingsRepo.find();
    const prompt = buildFidelityPrompt({
      instruction: item.instruction,
      defaults: settings?.defaults ?? {},
    });

    let verdict;
    try {
      const scores = await geminiPort.generateJson(prompt, FIDELITY_SCHEMA, {
        images: [
          { key: "REFERENCE", ...referenceImage },
          { key: "CANDIDATE", ...candidateImage },
        ],
      });
      verdict = judgeFidelity(scores);
    } catch (error) {
      await itemVersionsRepo.setFidelity(versionId, { error: error.message });
      return null;
    }
    await itemVersionsRepo.setFidelity(versionId, verdict);

    if (!verdict.pass) {
      // Auto-retry only the very first attempt. The retry's own verdict lands on
      // version 2 and, pass or fail, stops here — and a manual regenerate (version 3+)
      // is a human decision the gate must not fight.
      const versions = await itemVersionsRepo.listByItem(itemId);
      if (versions.length === 1) {
        const retrying = await datasetItemsRepo.update(itemId, {
          status: "generating",
          clearError: true,
        });
        await submitItemGeneration({
          workflowId: item.workflowId,
          item: retrying,
          sourceLocator: reference.pathname,
          instruction: item.instruction,
          versionNumber: versions.length + 1,
        });
      }
    }
    return verdict;
  };
}
