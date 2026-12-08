// Pure fidelity-gate rules — no I/O (apps/lora-studio/api/CLAUDE.md "Domain"). The gate is the
// automated version of the check a human does in Review: put the generated image next to
// its source reference and ask "is this still the same person, at the same level of
// realism?" Gemini supplies the per-axis scores; this module owns the prompt, the
// response schema, and the pass/fail policy, so the judgement thresholds live in code
// that unit tests can pin down rather than in a model reply.

/**
 * Per-axis minimum scores. Identity is the axis the whole product exists for, so it is
 * held strictest; the others catch the "plastic drift" failure modes (smoothed texture,
 * reshaped physique, beautified style) that erode a likeness without technically being
 * a different person.
 */
export const FIDELITY_THRESHOLDS = {
  identity: 0.8,
  skin_texture: 0.7,
  physique: 0.7,
  style: 0.7,
};

export const FIDELITY_AXES = Object.keys(FIDELITY_THRESHOLDS);

/** Structured-output schema for Gemini (title doubles as the fixture lookup key). */
export const FIDELITY_SCHEMA = {
  title: "ItemFidelity",
  type: "object",
  properties: {
    identity: { type: "number" },
    skin_texture: { type: "number" },
    physique: { type: "number" },
    style: { type: "number" },
    reasons: { type: "array", items: { type: "string" } },
  },
  required: ["identity", "skin_texture", "physique", "style"],
};

/**
 * The judge prompt. Placeholders: `{{instruction}}` — the edit the candidate was asked
 * to make, so requested changes are not scored as drift. Settings can override via
 * defaults.fidelity_prompt.
 */
export const DEFAULT_FIDELITY_PROMPT = `You are a strict quality gate for LoRA training images.
Two labeled images follow. REFERENCE is the ground-truth subject. CANDIDATE was generated from REFERENCE by an image-edit model given this instruction:
{{instruction}}

The instruction's requested changes (viewpoint, framing, pose, expression, lighting, background) are expected — do not penalise them. Score only unintended drift in the person themselves.

Score each axis from 0.0 (severe drift) to 1.0 (indistinguishable from the reference):
- identity: the same person. Facial geometry and bone structure, face shape and proportions, eye/nose/mouth shape and spacing, distinctive features, hair characteristics.
- skin_texture: the candidate keeps the reference's skin detail. Lost pores or grain, smoothed, airbrushed, waxy or plastic-looking skin scores low.
- physique: shoulders, neck, chest, arms, musculature, body tone, proportions and size match the reference, allowing for the requested pose or viewpoint change.
- style: the candidate matches the reference's rendering style and realism level. The reference may be stylized, AI-generated, or imperfect — matching THAT exact look scores high; an output that is more photorealistic, more polished, or more "AI-beautified" than its reference scores low.

A candidate that looks prettier, smoother, or cleaner than the reference is a failure of skin_texture and style, not an improvement.
For every axis scored below 0.9, add one short reason.
Return JSON only.`;

/**
 * @param {{ instruction?: string | null, defaults?: Record<string, unknown> | null }} input
 */
export function buildFidelityPrompt({ instruction, defaults = null }) {
  const override = typeof defaults?.fidelity_prompt === "string" ? defaults.fidelity_prompt.trim() : "";
  const body = override || DEFAULT_FIDELITY_PROMPT;
  return body.replaceAll("{{instruction}}", instruction?.trim() || "(none recorded)").trim();
}

/**
 * The backend owns the pass/fail policy — the model only reports scores. A score the
 * model failed to return is treated as 0 rather than skipped, so a malformed reply can
 * never wave a drifted image through.
 *
 * @param {Record<string, unknown>} scores
 * @returns {{ pass: boolean, scores: Record<string, number>, failures: { axis: string, score: number, threshold: number }[], reasons: string[] }}
 */
export function judgeFidelity(scores) {
  const normalized = {};
  const failures = [];
  for (const axis of FIDELITY_AXES) {
    const raw = Number(scores?.[axis]);
    const score = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 1) : 0;
    normalized[axis] = score;
    if (score < FIDELITY_THRESHOLDS[axis]) {
      failures.push({ axis, score, threshold: FIDELITY_THRESHOLDS[axis] });
    }
  }
  const reasons = Array.isArray(scores?.reasons)
    ? scores.reasons.filter((reason) => typeof reason === "string" && reason.trim()).slice(0, 10)
    : [];
  return { pass: failures.length === 0, scores: normalized, failures, reasons };
}
