import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveModel } from "../../../src/modules/gemini/domain/gemini-port.js";

// Domain-ring unit test: model choice is a rule, so it is tested without I/O
// (apps/lora-studio/api/CLAUDE.md "Testing the rings").

test("the fast tier wins over whatever the operator configured, on either provider", () => {
  // planner_model is the planner's setting; a task that asked for the fast tier asked
  // precisely because the planner's model is the wrong tool for it.
  assert.equal(
    resolveModel({ provider: "grok", tier: "fast", configuredModel: "grok-4.5" }),
    "grok-4.20-0309-non-reasoning",
  );
  assert.equal(
    resolveModel({ provider: "gemini", tier: "fast", configuredModel: "gemini-pro-latest" }),
    "gemini-flash-latest",
  );
});

test("the default tier honours the configured model", () => {
  assert.equal(resolveModel({ provider: "grok", configuredModel: "grok-4.3" }), "grok-4.3");
  assert.equal(
    resolveModel({ provider: "gemini", configuredModel: "gemini-2.5-pro" }),
    "gemini-2.5-pro",
  );
});

test("a model left on a Gemini name is ignored on xAI rather than sent there", () => {
  // Switching planner_provider to grok without clearing planner_model is the case that
  // produced it, and it is why the settings screen can read gemini while grok answers.
  assert.equal(
    resolveModel({ provider: "grok", configuredModel: "gemini-pro-latest" }),
    "grok-4.5",
  );
});

test("no configured model falls back to each provider's default", () => {
  assert.equal(resolveModel({ provider: "grok" }), "grok-4.5");
  assert.equal(resolveModel({ provider: "gemini" }), "gemini-pro-latest");
});
