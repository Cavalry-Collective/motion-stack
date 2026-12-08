import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_TRIGGER_WORD_PROMPT,
  buildTriggerWordPrompt,
  normalizeTriggerWord,
} from "../../../src/modules/workflows/domain/trigger-word.js";

test("buildTriggerWordPrompt fills name, type, and description placeholders", () => {
  const prompt = buildTriggerWordPrompt({
    name: "Mei — character v1",
    type: "character",
    description: "OC with silver hair",
  });

  assert.match(prompt, /Workflow name: Mei — character v1/);
  assert.match(prompt, /LoRA type: character/);
  assert.match(prompt, /Description: OC with silver hair/);
  assert.match(prompt, /activation tokens for LoRA training/);
  assert.match(prompt, /Digits and a single underscore are allowed/);
});

test("a Settings template replaces the default and still interpolates", () => {
  const prompt = buildTriggerWordPrompt({
    name: "Silk robe",
    type: "clothing",
    description: null,
    template: "Make a token for {{name}} ({{type}}): {{description}}",
  });

  assert.equal(prompt, "Make a token for Silk robe (clothing): (none)");
  assert.ok(!prompt.includes(DEFAULT_TRIGGER_WORD_PROMPT.slice(0, 40)));
});

test("normalizeTriggerWord lowercases, strips junk, and rejects too-short tokens", () => {
  assert.equal(normalizeTriggerWord("  Nira-One!  "), "nira_one");
  assert.equal(normalizeTriggerWord("My Special Character 01"), "my_special_character_01");
  assert.equal(normalizeTriggerWord("ab"), null);
  assert.equal(normalizeTriggerWord(""), null);
  assert.equal(normalizeTriggerWord(null), null);
});
