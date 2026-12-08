import { badGateway, conflict, notFound } from "../../../shared/utils/errors.js";
import {
  CAPTION_SAMPLE_SIZE,
  PROMPT_SUGGESTION_SCHEMA,
  buildPromptSuggestionPrompt,
  withLeadingTrigger,
} from "../domain/prompt-style.js";

/**
 * POST /workflows/:id/prompt-suggestions — one test prompt in the LoRA's family style,
 * drawn from its own captions (specs/010-redesign research R7). A short structured call
 * on the fast tier, like the trigger-word generator.
 */
export function makeSuggestPrompt({ workflowsRepo, datasetItemsRepo, geminiPort }) {
  return async function suggestPrompt(workflowId, { idea, description, reference_image: referenceImage } = {}) {
    const workflow = await workflowsRepo.findById(workflowId);
    if (!workflow) throw notFound("WORKFLOW_NOT_FOUND", "That workflow was not found.");
    if (!workflow.triggerWord) {
      throw conflict("TRIGGER_WORD_REQUIRED", "Set this LoRA's trigger word first; every test prompt leads with it.");
    }
    if (!workflow.family) {
      throw conflict("FAMILY_REQUIRED", "Choose this LoRA's base model family first; it decides how a prompt is written.");
    }

    const captions = (await datasetItemsRepo.listByWorkflow(workflowId))
      .map((item) => item.caption?.trim())
      .filter(Boolean)
      .slice(0, CAPTION_SAMPLE_SIZE);
    const raw = await geminiPort.generateJson(
      buildPromptSuggestionPrompt({ family: workflow.family, type: workflow.type, triggerWord: workflow.triggerWord, captions, idea, description, hasReference: Boolean(referenceImage) }),
      PROMPT_SUGGESTION_SCHEMA,
      {
        tier: "fast",
        images: referenceImage
          ? [{ key: "reference", buffer: Buffer.from(referenceImage.data, "base64"), contentType: referenceImage.content_type }]
          : [],
      },
    );
    const prompt = typeof raw?.prompt === "string" ? raw.prompt.trim() : "";
    if (!prompt) {
      throw badGateway("PROMPT_SUGGESTION_INVALID", "The model returned no prompt. Try again.");
    }

    return { prompt: withLeadingTrigger({ prompt, triggerWord: workflow.triggerWord, family: workflow.family }) };
  };
}
