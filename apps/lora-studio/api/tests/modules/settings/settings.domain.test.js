import assert from "node:assert/strict";
import { test } from "node:test";

import {
  connectionsReady,
  envEndpointPlaintext,
  maskToken,
  mergeSection,
  mergeTokens,
  saveEveryProblems,
  viewEndpoints,
} from "../../../src/modules/settings/domain/settings.js";
import {
  recommendedForReset,
  withRecommendedDefaults,
} from "../../../src/modules/settings/domain/recommended-defaults.js";
import { FAMILY_DEFAULTS } from "../../../src/modules/training/domain/training-params.js";
import { deriveTokenKey, makeTokenCipher } from "../../../src/shared/utils/token-cipher.js";

// Domain-ring unit tests: pure rules, no database, no HTTP.

test("a masked token reveals presence and the last four characters only", () => {
  assert.deepEqual(maskToken("rp_live_9c41"), { present: true, last4: "9c41" });
  assert.deepEqual(maskToken(null), { present: false, last4: null });
  assert.deepEqual(maskToken(""), { present: false, last4: null });
});

test("a connection is ready when its key is set, and the planner follows the chosen provider", () => {
  const tokens = (present) => ({
    runpod: { present: present.includes("runpod") },
    gemini: { present: present.includes("gemini") },
    xai: { present: present.includes("xai") },
  });
  const grok = { planner_provider: "grok" };
  const gemini = { planner_provider: "gemini" };

  assert.deepEqual(connectionsReady({ tokens: tokens([]), defaults: grok }), {
    runpod: false,
    planner: false,
    plannerProvider: "grok",
  });
  assert.deepEqual(connectionsReady({ tokens: tokens(["runpod", "gemini"]), defaults: grok }), {
    runpod: true,
    planner: false,
    plannerProvider: "grok",
  });
  assert.deepEqual(connectionsReady({ tokens: tokens(["gemini"]), defaults: gemini }).planner, true);
  // Test mode swaps every provider for its stub, so nothing waits on a key there.
  assert.deepEqual(connectionsReady({ tokens: tokens([]), defaults: grok }, { stubbed: true }), {
    runpod: true,
    planner: true,
    plannerProvider: "grok",
  });
});

test("merging tokens distinguishes absent, blank, and explicitly cleared", () => {
  const encrypt = (plaintext) => ({ sealed: plaintext });
  const stored = { runpod: { sealed: "keep-me" }, civitai: { sealed: "clear-me" } };

  const merged = mergeTokens(
    stored,
    { civitai: null, gemini: "new-key", tensorart: "   " },
    encrypt,
  );

  assert.deepEqual(merged.runpod, { sealed: "keep-me" }, "absent field is untouched");
  assert.equal("civitai" in merged, false, "null clears the token");
  assert.deepEqual(merged.gemini, { sealed: "new-key" });
  assert.equal("tensorart" in merged, false, "a blank value never stores an empty token");
});

test("a blank string preserves the stored token rather than wiping it", () => {
  const stored = { runpod: { sealed: "keep-me" } };

  const merged = mergeTokens(stored, { runpod: "" }, () => ({ sealed: "should-not-happen" }));

  assert.deepEqual(merged.runpod, { sealed: "keep-me" });
});

test("a section patch merges key by key", () => {
  assert.deepEqual(mergeSection({ a: 1, b: 2 }, { b: 3 }), { a: 1, b: 3 });
  assert.deepEqual(mergeSection({ a: 1 }, undefined), { a: 1 });
});

test("editing one training field keeps the rest of that family's recipe", () => {
  // Settings sends only what the operator touched. A top-level merge would swap the whole
  // recipe for that one field and drop the other ten.
  const stored = {
    edit_model: "qwen",
    training_params_sdxl: { epochs: 10, network_dim: 16, lr: 1e-4 },
  };

  const merged = mergeSection(stored, { training_params_sdxl: { epochs: 20 } });

  assert.deepEqual(merged.training_params_sdxl, { epochs: 20, network_dim: 16, lr: 1e-4 });
  assert.equal(merged.edit_model, "qwen", "other keys are untouched");
});

test("a family with no stored recipe takes the patch whole", () => {
  const merged = mergeSection({}, { training_params_flux: { epochs: 20 } });
  assert.deepEqual(merged.training_params_flux, { epochs: 20 });
});

test("a partly-stored recipe still reads back complete, so Settings is never blank", () => {
  const view = withRecommendedDefaults({ training_params_sdxl: { epochs: 20 } });

  assert.equal(view.training_params_sdxl.epochs, 20, "the stored value wins");
  assert.equal(
    view.training_params_sdxl.network_dim,
    FAMILY_DEFAULTS.sdxl.network_dim,
    "a field the row never stored shows the value the run will actually use",
  );
  assert.deepEqual(withRecommendedDefaults(null).training_params_flux, FAMILY_DEFAULTS.flux);
});

test("save every N epochs is checked against the epochs the save would leave, not only the ones it sent", () => {
  // Stored epochs 6 and a patch that moves only save_every to 8: the DTO sees no epochs to
  // compare with, so the merged recipe is what decides.
  const merged = withRecommendedDefaults(
    mergeSection({ training_params_sdxl: { epochs: 6 } }, { training_params_sdxl: { save_every: 8 } }),
  );
  assert.deepEqual(saveEveryProblems(merged, ["training_params_sdxl"]), [
    { field: "defaults.training_params_sdxl.save_every", message: "save_every must not exceed epochs." },
  ]);

  // A field never stored counts at the family default (epochs 10).
  const onDefaults = withRecommendedDefaults({ training_params_flux: { save_every: 12 } });
  assert.equal(saveEveryProblems(onDefaults, ["training_params_flux"]).length, 1);
  assert.deepEqual(saveEveryProblems(withRecommendedDefaults({ training_params_flux: { save_every: 10 } }), ["training_params_flux"]), []);

  // A recipe the patch did not touch is not this save's problem.
  assert.deepEqual(saveEveryProblems(merged, ["listing_prompt"]), []);
});

test("the recommended values sent for Reset cover each edited prompt and recipe, not the legacy aliases", () => {
  const recommended = recommendedForReset();

  for (const key of ["planner_prompt", "planner_type_pose", "trigger_word_prompt_flux", "caption_prompt_sdxl", "caption_prompt_location", "listing_prompt"]) {
    assert.equal(typeof recommended[key], "string", key);
  }
  assert.deepEqual(recommended.training_params_sdxl, FAMILY_DEFAULTS.sdxl);
  for (const key of ["planner_prompt_sdxl", "trigger_word_prompt", "caption_prompt_danbooru", "axes_catalog", "edit_model"]) {
    assert.equal(key in recommended, false, key);
  }
});

test("AES-256-GCM token blobs round-trip and hide the plaintext", () => {
  const cipher = makeTokenCipher(deriveTokenKey("a".repeat(32)));

  const blob = cipher.encrypt("rp_live_secret");

  assert.ok(!JSON.stringify(blob).includes("rp_live_secret"));
  assert.equal(cipher.decrypt(blob), "rp_live_secret");
});

test("the key is derived from the session secret, so another secret cannot decrypt", () => {
  const blob = makeTokenCipher(deriveTokenKey("a".repeat(32))).encrypt("rp_live_secret");
  const other = makeTokenCipher(deriveTokenKey("b".repeat(32)));

  assert.throws(() => other.decrypt(blob));
});

test("envEndpointPlaintext reads only the endpoint env vars, trimmed, blank as absent", () => {
  assert.deepEqual(
    envEndpointPlaintext({
      RUNPOD_ENDPOINT_QWEN_EDIT: " ep-qwen ",
      RUNPOD_ENDPOINT_LORA_TRAIN: "ep-train",
      SOMETHING_ELSE: "ignored",
    }),
    {
      qwen_edit: "ep-qwen",
      lora_train: "ep-train",
      preview: undefined,
    },
  );
});

test("a stored endpoint id wins over its env fallback, and an unset one falls through", () => {
  const view = viewEndpoints(
    { qwen_edit: "settings-value" },
    { qwen_edit: "env-value", lora_train: "env-train" },
  );

  assert.deepEqual(view.qwen_edit, { value: "settings-value", source: "settings" });
  assert.deepEqual(view.lora_train, { value: "env-train", source: "env" });
  assert.deepEqual(view.preview, { value: null, source: null });
});

test("a blank stored endpoint id is treated as unset, not as an empty override", () => {
  const view = viewEndpoints({ qwen_edit: "  " }, { qwen_edit: "env-value" });

  assert.deepEqual(view.qwen_edit, { value: "env-value", source: "env" });
});

test("a tampered ciphertext fails the authentication tag", () => {
  const cipher = makeTokenCipher(deriveTokenKey("a".repeat(32)));
  const blob = cipher.encrypt("rp_live_secret");

  const tampered = { ...blob, ciphertext: Buffer.from("tampered").toString("base64") };

  assert.throws(() => cipher.decrypt(tampered));
});
