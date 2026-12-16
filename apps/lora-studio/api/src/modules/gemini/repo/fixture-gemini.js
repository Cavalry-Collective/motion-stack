import { badGateway } from "../../../shared/utils/errors.js";

// The GeminiPort adapter used automatically in tests and test mode.
// It never calls the network; instead it reads back just enough of the prompt it was
// given to produce a deterministic, schema-shaped answer, so callers (the planner, the
// captioner) exercise their real prompt-building and response-normalizing code paths
// end to end with zero external calls.

const SLOT_LINE = /^- (S\d+) \(([^)]*)\)$/gm;
const REFERENCE_LINE = /^- R(\d+) \(position (\d+)/gm;
const CAPTION_LABEL = /Caption image slot "([^"]+)"/;
const LISTING_NAME = /^Workflow name: (.+)$/m;
const LISTING_TRIGGER = /^Trigger word: (.+)$/m;
const LISTING_TYPE = /^Subject type: (.+)$/m;
const TRIGGER_NAME = /Workflow name: (.+)$/m;
const TRIGGER_TYPE = /LoRA type: (.+)$/m;

function fixturePlannerSlots(prompt) {
  const slots = [...prompt.matchAll(SLOT_LINE)].map(([, slotId, label]) => ({
    slot_id: slotId,
    instruction: `${label} — test-fixture edit instruction for ${slotId}.`,
  }));
  const references = [...prompt.matchAll(REFERENCE_LINE)].map(([, position]) => `R${position}`);
  if (references.length === 0) return { slots };
  return {
    slots: slots.map((slot, index) => ({
      ...slot,
      reference_key: references[index % references.length],
      operation: "edit",
      changes: [],
    })),
  };
}

function fixtureItemCaption(prompt) {
  const [, label] = CAPTION_LABEL.exec(prompt) ?? [];
  return {
    description: `${label ?? "the subject"}, test-fixture description`,
    tags: ["fixture", "test-mode"],
  };
}

function fixtureModelListing(prompt) {
  const [, name] = LISTING_NAME.exec(prompt) ?? [];
  const [, trigger] = LISTING_TRIGGER.exec(prompt) ?? [];
  const [, type] = LISTING_TYPE.exec(prompt) ?? [];
  const triggerWord = trigger && trigger !== "(none)" ? trigger : null;

  return {
    name: name ?? "Test-fixture LoRA",
    description: `A test-fixture ${type ?? "subject"} LoRA listing.${triggerWord ? ` Trigger word: **${triggerWord}**.` : ""}`,
    tags: [type ?? "subject", "fixture", "test-mode"],
    recommended: { weight_range: "0.6-0.9", steps: 30, cfg: 7, sampler: "dpmpp_2m_karras" },
    example_prompts: [`${triggerWord ?? "subject"}, test-fixture example prompt`],
  };
}

/** Deterministic invented token derived from the prompt so Start-form e2e is stable. */
const SUGGESTION_STYLE = /^Style: (tags|prose)$/m;
const SUGGESTION_IDEA = /^Idea: (.+)$/m;
const SUGGESTION_DESCRIPTION = /^Description: (.+)$/m;

/** Leaves the trigger word out on purpose, so test mode exercises the service adding it. */
function fixturePromptSuggestion(prompt) {
  const [, style] = SUGGESTION_STYLE.exec(prompt) ?? [];
  const [, idea] = SUGGESTION_IDEA.exec(prompt) ?? [];
  // The creator's own words win, so each test prompt written from words stays distinct.
  const [, description] = SUGGESTION_DESCRIPTION.exec(prompt) ?? [];
  const scene = description
    ? description.toLowerCase()
    : idea && !idea.startsWith("(none")
      ? idea.toLowerCase()
      : "soft window light";
  return style === "tags"
    ? { prompt: `1person, solo, upper body, ${scene}, looking at viewer` }
    : { prompt: `Standing by a window in ${scene}, looking at the camera` };
}

function fixtureTriggerWord(prompt) {
  const [, name] = TRIGGER_NAME.exec(prompt) ?? [];
  const [, type] = TRIGGER_TYPE.exec(prompt) ?? [];
  const slug = (name ?? "fixture")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 8);
  const base = slug.length >= 3 ? slug : "fixture";
  const suffix = type === "character" ? "person" : "tok";
  return { trigger_word: `${base}_${suffix}` };
}

const CHECKPOINT_RENDER_LINE = /^- (C\d+): epoch (\d+), weight ([\d.]+)$/gm;

/**
 * Likeness that rises with training and levels off by epoch 6, and drops a little at lower
 * weights, so test mode's pick is an earlier checkpoint than the last, at a weight below
 * 1.0: epochs 2, 4, 6, 8 and 10 pick epoch 6 at weight 0.8.
 */
function fixtureCheckpointLikeness(prompt) {
  return {
    scores: [...prompt.matchAll(CHECKPOINT_RENDER_LINE)].map(([, key, epoch, weight]) => ({
      key,
      face_visible: true,
      identity: Math.round((Math.min(0.9, 0.6 + 0.05 * Number(epoch)) - (1 - Number(weight)) * 0.1) * 100) / 100,
    })),
  };
}

export function makeFixtureGemini() {
  return {
    // Synchronous under the hood; the GeminiPort contract only requires the return
    // value to be awaitable, which a plain object already is.
    generateJson(prompt, schema) {
      switch (schema?.title) {
        case "PlannerSlots":
          return fixturePlannerSlots(prompt);
        case "ItemCaption":
          return fixtureItemCaption(prompt);
        case "ModelListing":
          return fixtureModelListing(prompt);
        case "TriggerWord":
          return fixtureTriggerWord(prompt);
        case "PromptSuggestion":
          return fixturePromptSuggestion(prompt);
        case "ItemFidelity":
          // Deterministically passing, so test-mode expand flows never trigger the
          // gate's auto-retry; failing paths are exercised with bespoke fakes.
          return { identity: 0.95, skin_texture: 0.92, physique: 0.93, style: 0.94, reasons: [] };
        case "CheckpointLikeness":
          return fixtureCheckpointLikeness(prompt);
        case "FaceBox":
          // A face in the upper middle, as in a typical portrait, so test mode cuts a real
          // crop; the no-face fallback is exercised with bespoke fakes.
          return { found: true, ymin: 150, xmin: 350, ymax: 450, xmax: 650 };
        default:
          throw badGateway(
            "GEMINI_FIXTURE_UNKNOWN_SCHEMA",
            `No test-mode fixture is registered for schema "${schema?.title ?? "(untitled)"}".`,
          );
      }
    },
  };
}
