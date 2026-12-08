import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_CAPTION_FAMILY_GUIDANCE,
  DEFAULT_CAPTION_TYPE_GUIDANCE,
  buildCaptionPrompt,
  captionFamilyGuidance,
  captionTypeGuidance,
  composeCaption,
  needsGemini,
} from "../../../src/modules/dataset/domain/captions.js";
import { FAMILIES } from "../../../src/modules/training/domain/training-params.js";

test("trigger_only never needs Gemini", () => {
  assert.equal(needsGemini("trigger_only"), false);
  assert.equal(needsGemini("natural_language"), true);
  assert.equal(needsGemini("danbooru"), true);
});

test("the stored caption is the description alone — the trigger word is not baked in", () => {
  // Trigger word is a later step than Caption, so at caption time the word may not exist
  // yet. The zip prepends it at build time instead (review round 20).
  assert.equal(
    composeCaption({ triggerWord: "sh0t04", description: "a woman in a silk robe", style: "natural_language" }),
    "a woman in a silk robe",
  );
});

test("trigger_only composes to the trigger word alone, ignoring any description", () => {
  assert.equal(
    composeCaption({ triggerWord: "sh0t04", description: "ignored", style: "trigger_only" }),
    "sh0t04",
  );
});

test("a caption written before any trigger word exists is still the description", () => {
  assert.equal(
    composeCaption({ triggerWord: null, description: "a woman in a silk robe", style: "natural_language" }),
    "a woman in a silk robe",
  );
});

test("an SDXL caption is the tag list, not the prose field", () => {
  // Observed in production: 36 items captioned "" with 36 full tag arrays. The prompt had
  // asked for tags, so the model left the field named `description` empty and put them
  // where they belong — and the app stored the empty one.
  assert.equal(
    composeCaption({
      triggerWord: "sh0t04",
      description: "",
      tags: ["front view", "neutral expression", "rain jacket", "outdoors"],
      family: "sdxl",
      style: "natural_language",
    }),
    "front view, neutral expression, rain jacket, outdoors",
  );

  // And it stays the tag list even when the model does fill the prose field, so an SDXL
  // dataset can't be captioned in the form it doesn't train on.
  assert.equal(
    composeCaption({
      triggerWord: null,
      description: "A woman stands on a path wearing a yellow rain jacket.",
      tags: ["front view", "rain jacket"],
      family: "sdxl",
      style: "natural_language",
    }),
    "front view, rain jacket",
  );
});

test("a prose family keeps the sentence, and falls back to tags rather than storing nothing", () => {
  assert.equal(
    composeCaption({
      triggerWord: null,
      description: "A woman laughs by a pool.",
      tags: ["laughing", "pool"],
      family: "flux",
      style: "natural_language",
    }),
    "A woman laughs by a pool.",
  );
  assert.equal(
    composeCaption({
      triggerWord: null,
      description: "  ",
      tags: ["laughing", "pool"],
      family: "flux",
      style: "natural_language",
    }),
    "laughing, pool",
  );
});

test("no trigger word and no description composes to an empty caption, never undefined text", () => {
  assert.equal(composeCaption({ triggerWord: null, description: "", style: "natural_language" }), "");
});

test("the caption prompt names the family's form, the slot, and type-specific guidance", () => {
  const prompt = buildCaptionPrompt({
    item: { id: "1", label: "three-quarter", slotId: "S06", instruction: "turn her head three-quarters left" },
    family: "sdxl",
    type: "character",
  });

  assert.match(prompt, /Caption image slot "three-quarter"/);
  assert.match(prompt, /character LoRA/);
  assert.match(prompt, /comma-separated tags/);
  assert.match(prompt, /Danbooru-style vocabulary/);
  assert.match(prompt, /Do not describe:/);
  assert.match(prompt, /face shape/);
  assert.match(prompt, /The trigger represents the character/);
  assert.match(prompt, /turn her head three-quarters left/);
  assert.match(prompt, /Do not include the trigger word/);
});

test("the family's form is stated last and outranks a type prompt that names its own", () => {
  // The Settings type prompt an operator had saved ended "Natural language for
  // Flux-style; keep it one clear sentence", which sat above the SDXL tag rules and won —
  // an SDXL dataset captioned as prose. Type guidance says what to look at; the family
  // says how to write it.
  const prompt = buildCaptionPrompt({
    item: { id: "1", label: "three-quarter", slotId: "S06", instruction: null },
    family: "sdxl",
    type: "character",
    defaults: {
      caption_prompt_character: "Character LoRA. Natural language for Flux-style; one clear sentence.",
    },
  });

  assert.ok(
    prompt.indexOf("Natural language for Flux-style") <
      prompt.indexOf("Write concise comma-separated tags."),
    "the family's form must come after the type guidance it has to override",
  );
  assert.match(prompt, /overrides any style the guidance above suggests/);
});

test("an uploaded item is not described as a plan slot with planned attributes", () => {
  // Upload mode names the item after the file (upload-items.js), and there is no slot —
  // so quoting it as one told the model "IMG_4821.jpg" was a set of attributes to find.
  const prompt = buildCaptionPrompt({
    item: { id: "abc", label: "IMG_4821.jpg", slotId: null, instruction: null },
    family: "sdxl",
    type: "character",
    hasImage: true,
  });

  assert.doesNotMatch(prompt, /fills the slot/);
  assert.doesNotMatch(prompt, /planned to show these attributes/);
  assert.match(prompt, /Caption the attached image for a character LoRA training dataset\./);
});

test("clothing type uses clothing guidance rather than character identity rules", () => {
  const prompt = buildCaptionPrompt({
    item: { id: "1", label: "robe", slotId: "S01", instruction: null },
    family: "flux",
    type: "clothing",
  });
  assert.match(prompt, /clothing LoRA/);
  assert.match(prompt, /Describe the garment completely/);
  assert.match(prompt, /Keep the wearer generic/);
  assert.match(prompt, /natural-language sentence/);
});

test("Settings override wins over the built-in type guidance", () => {
  assert.equal(
    captionTypeGuidance({
      type: "character",
      defaults: { caption_prompt_character: "Custom character rules." },
    }),
    "Custom character rules.",
  );
  assert.equal(
    captionTypeGuidance({ type: "character", defaults: {} }),
    DEFAULT_CAPTION_TYPE_GUIDANCE.character,
  );
});

test("with the image attached the prompt captions what is visible, not what was intended", () => {
  const item = {
    id: "1",
    label: "three-quarter",
    slotId: "S06",
    instruction: "turn her head three-quarters left",
  };
  const prompt = buildCaptionPrompt({ item, family: "flux", type: "character", hasImage: true });

  assert.match(prompt, /Caption the attached image/);
  assert.match(prompt, /Describe only what is visible/);
  assert.match(prompt, /where they disagree, describe the image, not the instruction/);
  // The slot and the instruction are still in the prompt — demoted to context, not dropped.
  assert.match(prompt, /three-quarter/);
  assert.match(prompt, /turn her head three-quarters left/);
});

test("with no image the prompt keeps captioning from the intended edit", () => {
  const item = { id: "1", label: "three-quarter", slotId: "S06", instruction: "turn her head left" };

  const blind = buildCaptionPrompt({ item, family: "flux", type: "character" });

  assert.match(blind, /Caption image slot "three-quarter"/);
  assert.doesNotMatch(blind, /attached image/);
  assert.equal(
    blind,
    buildCaptionPrompt({ item, family: "flux", type: "character", hasImage: false }),
  );
});

test("the label's planned axis:value combo is surfaced as attributes to look for, not just an identifier", () => {
  const item = {
    id: "1",
    label: "viewpoint: 3/4 · expression: laugh",
    slotId: "S06",
    instruction: "turn her head three-quarters left",
  };

  const withImage = buildCaptionPrompt({ item, family: "flux", type: "character", hasImage: true });
  assert.match(withImage, /It was planned to show these attributes/);
  assert.match(withImage, /viewpoint: 3\/4 · expression: laugh/);

  const blind = buildCaptionPrompt({ item, family: "flux", type: "character", hasImage: false });
  assert.match(blind, /The image was planned to show these attributes: viewpoint: 3\/4 · expression: laugh/);
});

test("the caption prompt falls back to slotId, then id, when there is no label", () => {
  const bySlot = buildCaptionPrompt({ item: { id: "1", label: null, slotId: "S06", instruction: null }, family: "flux" });
  assert.match(bySlot, /Caption image slot "S06"/);

  // No slot means no slot language: an item identified only by its id is an image, and
  // calling it a slot invents plan structure that never existed.
  const byId = buildCaptionPrompt({ item: { id: "item-1", label: null, slotId: null, instruction: null }, family: "flux" });
  assert.match(byId, /Caption the image "item-1"/);
});

test("a caption form exists for every family a target can carry, and no others", () => {
  // A family's guidance is only reachable if some checkpoint carries that family, which
  // is what made "krea" dead configuration: it had guidance nothing could ever ask for.
  assert.deepEqual(Object.keys(DEFAULT_CAPTION_FAMILY_GUIDANCE).sort(), [...FAMILIES].sort());
  assert.match(DEFAULT_CAPTION_FAMILY_GUIDANCE.flux, /natural-language sentence/);
  assert.match(DEFAULT_CAPTION_FAMILY_GUIDANCE.sdxl, /comma-separated tags/);
});

test("the caption form follows the family, not the request", () => {
  assert.match(captionFamilyGuidance({ family: "sdxl" }), /comma-separated tags/);
  assert.match(captionFamilyGuidance({ family: "flux" }), /natural-language sentence/);
});

test("an operator's Settings override wins over the built-in form", () => {
  const defaults = { caption_prompt_sdxl: "Only booru tags, nothing else." };
  assert.equal(captionFamilyGuidance({ family: "sdxl", defaults }), "Only booru tags, nothing else.");
  // …and a row saved under the older style key still counts.
  assert.equal(
    captionFamilyGuidance({ family: "sdxl", defaults: { caption_prompt_danbooru: "Legacy tags." } }),
    "Legacy tags.",
  );
});
