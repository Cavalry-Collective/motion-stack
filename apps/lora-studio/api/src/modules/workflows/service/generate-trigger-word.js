import { badGateway } from "../../../shared/utils/errors.js";
import { promptForFamily } from "../../settings/domain/prompt-for-family.js";
import {
  TRIGGER_WORD_SCHEMA,
  buildTriggerWordPrompt,
  normalizeTriggerWord,
} from "../domain/trigger-word.js";

/**
 * POST /trigger-words/generate — invent a trigger token from the Start form fields
 * via Gemini, using the Settings prompt when one is set.
 */
export function makeGenerateTriggerWord({ geminiPort, settingsRepo }) {
  return async function generateTriggerWord({ name, type, description }) {
    const settings = await settingsRepo.find();
    // Start form has no training family yet — use the SDXL (house) template.
    const template = promptForFamily(settings?.defaults, "trigger_word_prompt", "sdxl");

    const prompt = buildTriggerWordPrompt({ name, type, description, template });
    const raw = await geminiPort.generateJson(prompt, TRIGGER_WORD_SCHEMA);
    const triggerWord = normalizeTriggerWord(raw?.trigger_word);

    if (!triggerWord) {
      throw badGateway(
        "TRIGGER_WORD_INVALID",
        "Gemini returned a trigger word that could not be used. Try again.",
      );
    }

    return { trigger_word: triggerWord };
  };
}
