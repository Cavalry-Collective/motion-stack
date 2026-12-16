// Pure rules for scoring a trained LoRA's test renders against the creator's photo — no
// I/O (apps/lora-studio/api/CLAUDE.md "Domain"). Train picks a checkpoint by these scores
// (web train-results-model.ts `autoPick`). Gemini answers with an identity score per
// render; this module owns the prompt, the answer's shape and how scores are kept.

/** Structured-output schema for Gemini (title doubles as the fixture lookup key). */
export const CHECKPOINT_LIKENESS_SCHEMA = {
  title: "CheckpointLikeness",
  type: "object",
  properties: {
    scores: {
      type: "array",
      items: {
        type: "object",
        properties: {
          key: { type: "string" },
          face_visible: { type: "boolean" },
          identity: { type: "number" },
        },
        required: ["key", "face_visible", "identity"],
      },
    },
  },
  required: ["scores"],
};

/**
 * The judge prompt for one checkpoint's renders, each named by a key the answer repeats.
 * The identity criterion is the dataset gate's (dataset/domain/fidelity.js), so a render
 * and a dataset image are judged by the same words.
 *
 * @param {{ renders: { key: string, epoch: number, weight: number }[] }} input
 */
export function buildCheckpointLikenessPrompt({ renders }) {
  return [
    "You judge how well a trained LoRA keeps a real person's likeness.",
    "REFERENCE is a real photo of the person. Each image after it was rendered by the LoRA from a text prompt:",
    ...renders.map(({ key, epoch, weight }) => `- ${key}: epoch ${epoch}, weight ${weight}`),
    "",
    "For every rendered image, score identity from 0.0 (a different person) to 1.0 (unmistakably the same person):",
    "facial geometry and bone structure, face shape and proportions, eye, nose and mouth shape and spacing, distinctive features, hair characteristics.",
    "Ignore pose, framing, clothing, lighting, background and rendering style: the prompt asked for those.",
    "When a render shows no face (a back view, or a face too small to judge), set face_visible to false and identity to 0.",
    "Answer once for every key. Return JSON only.",
  ].join("\n");
}

/**
 * The scores kept for one checkpoint, by render pathname. A render the judge could not see
 * a face in, or did not answer for, gets no score, so it never drags a checkpoint down.
 *
 * @param {{ answer: { scores?: { key: string, face_visible?: boolean, identity?: number }[] } | null, renders: { key: string, pathname: string }[] }} input
 * @returns {Record<string, number>}
 */
export function likenessByPathname({ answer, renders }) {
  const byKey = new Map((Array.isArray(answer?.scores) ? answer.scores : []).map((score) => [score?.key, score]));
  const kept = {};
  for (const { key, pathname } of renders) {
    const score = byKey.get(key);
    const identity = Number(score?.identity);
    if (!score?.face_visible || !Number.isFinite(identity)) continue;
    kept[pathname] = Math.round(Math.min(Math.max(identity, 0), 1) * 100) / 100;
  }
  return kept;
}
