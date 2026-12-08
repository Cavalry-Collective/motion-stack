import { notFound } from "../../../shared/utils/errors.js";
import { withRecommendedDefaults } from "../../settings/domain/recommended-defaults.js";
import { buildListingPrompt, MODEL_LISTING_SCHEMA, normaliseListing } from "../domain/listing.js";

const SAMPLE_CAPTION_COUNT = 5;

/**
 * POST /workflows/:id/listing — Gemini drafts the Deliver step's listing
 * (specs/002-wrapper-api/spec.md "Deliver"). The draft is returned, never stored: the
 * user edits it on screen and the edited version is what POST /publish carries.
 */
export function makeDraftListing({
  workflowsRepo,
  trainingTargetsRepo,
  datasetItemsRepo,
  geminiPort,
  settingsRepo,
}) {
  return async function draftListing(workflowId) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");

    const [targets, items, settings] = await Promise.all([
      trainingTargetsRepo.listByWorkflow(workflowId),
      datasetItemsRepo.listByWorkflow(workflowId),
      settingsRepo.find(),
    ]);

    const defaults = withRecommendedDefaults(settings?.defaults);
    const template =
      typeof defaults.listing_prompt === "string" && defaults.listing_prompt.trim()
        ? defaults.listing_prompt
        : null;

    const prompt = buildListingPrompt({
      workflow,
      targets,
      imageCount: items.length,
      sampleCaptions: items
        .map((item) => item.caption)
        .filter(Boolean)
        .slice(0, SAMPLE_CAPTION_COUNT),
      template,
    });

    const draft = await geminiPort.generateJson(prompt, MODEL_LISTING_SCHEMA);
    return normaliseListing(draft, workflow);
  };
}
