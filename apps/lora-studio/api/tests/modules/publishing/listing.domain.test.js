import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_LISTING_PROMPT,
  buildListingPrompt,
  normaliseListing,
} from "../../../src/modules/publishing/domain/listing.js";

const workflow = {
  name: "Mei — character v1",
  type: "character",
  triggerWord: "me1char",
  description: "Studio notes",
};

test("DEFAULT_LISTING_PROMPT exposes the placeholders Settings documents", () => {
  for (const key of [
    "{{name}}",
    "{{type}}",
    "{{trigger_word}}",
    "{{description}}",
    "{{image_count}}",
    "{{targets}}",
    "{{sample_captions}}",
  ]) {
    assert.match(DEFAULT_LISTING_PROMPT, new RegExp(key.replace(/[{}]/g, "\\$&")));
  }
});

test("buildListingPrompt fills placeholders from workflow context", () => {
  const prompt = buildListingPrompt({
    workflow,
    targets: [
      {
        family: "sdxl",
        checkpointDisplay: "SDXL 1.0",
        checkpointId: "sdxl-1.0",
        params: { network_dim: 32, alpha: 16, epochs: 10 },
      },
    ],
    imageCount: 24,
    sampleCaptions: ["me1char, standing outdoors"],
  });

  assert.match(prompt, /Mei — character v1/);
  assert.match(prompt, /me1char/);
  assert.match(prompt, /Trained on 24 images/);
  assert.match(prompt, /SDXL 1\.0 \(sdxl\)/);
  assert.match(prompt, /standing outdoors/);
  assert.match(prompt, /Notes from the author: Studio notes/);
  assert.doesNotMatch(prompt, /recommends a LoRA weight/, "no weight is claimed until the author picks one");

  const weighted = buildListingPrompt({ workflow: { ...workflow, recommendedWeight: 0.8 }, targets: [], imageCount: 24, sampleCaptions: [] });
  assert.match(weighted, /recommends a LoRA weight of 0\.8/);
});

test("buildListingPrompt accepts a custom Settings template", () => {
  const prompt = buildListingPrompt({
    workflow,
    targets: [],
    imageCount: 1,
    sampleCaptions: [],
    template: "Custom listing for {{name}} / {{trigger_word}}",
  });
  assert.equal(prompt, "Custom listing for Mei — character v1 / me1char");
});

test("normaliseListing falls back to workflow name when Gemini omits it", () => {
  const listing = normaliseListing({ description: "Hi", tags: [], recommended: {}, example_prompts: [] }, workflow);
  assert.equal(listing.name, workflow.name);
  assert.equal(listing.trigger_word, "me1char");
});
