import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { promptForFamily } from "../../../src/modules/settings/domain/prompt-for-family.js";

describe("promptForFamily", () => {
  it("prefers the family-specific key over the legacy single key", () => {
    assert.equal(
      promptForFamily(
        { planner_prompt: "legacy", planner_prompt_sdxl: "sdxl-only" },
        "planner_prompt",
        "sdxl",
      ),
      "sdxl-only",
    );
  });

  it("falls back to the legacy key when the family key is missing", () => {
    assert.equal(
      promptForFamily({ trigger_word_prompt: "legacy-trigger" }, "trigger_word_prompt", "flux"),
      "legacy-trigger",
    );
  });

  it("returns null when nothing is set so the caller uses the built-in", () => {
    assert.equal(promptForFamily({}, "planner_prompt", "sdxl"), null);
    assert.equal(promptForFamily({ planner_prompt_sdxl: "   " }, "planner_prompt", "sdxl"), null);
  });
});
