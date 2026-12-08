import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_PLANNER_PROVIDER } from "../../../src/modules/gemini/domain/gemini-port.js";
import { makeProviderRouter } from "../../../src/modules/gemini/repo/provider-router.gemini.js";

// The provider is an operator setting rather than a boot-time env read, so these assert
// the one property that buys: a change in Settings reaches the very next call.

function buildRouter(initialProvider) {
  const state = { provider: initialProvider, calls: [] };
  const adapter = (name) => ({
    async generateJson(prompt, schema, options) {
      state.calls.push({ name, prompt, schema, options });
      return { from: name };
    },
  });

  const router = makeProviderRouter({
    settingsRepo: { find: async () => ({ defaults: { planner_provider: state.provider } }) },
    grok: adapter("grok"),
    gemini: adapter("gemini"),
  });

  return { router, state };
}

test("the configured provider serves the call", async () => {
  const { router, state } = buildRouter("gemini");

  assert.deepEqual(await router.generateJson("p", { title: "T" }), { from: "gemini" });
  assert.equal(state.calls.at(-1).name, "gemini");
});

test("a provider change is picked up on the next call, with no restart", async () => {
  const { router, state } = buildRouter("grok");
  await router.generateJson("p", { title: "T" });
  assert.equal(state.calls.at(-1).name, "grok");

  state.provider = "gemini";
  await router.generateJson("p", { title: "T" });

  assert.equal(state.calls.at(-1).name, "gemini");
});

test("an unset or unrecognised provider falls to the default rather than failing", async () => {
  for (const stored of [undefined, null, "", "anthropic"]) {
    const { router, state } = buildRouter(stored);
    await router.generateJson("p", { title: "T" });
    assert.equal(state.calls.at(-1).name, DEFAULT_PLANNER_PROVIDER);
  }
});

test("prompt, schema and images reach the adapter untouched", async () => {
  const { router, state } = buildRouter("grok");
  const schema = { title: "AnySchema" };
  const options = { images: [{ key: "R1", buffer: Buffer.from("x"), contentType: "image/png" }] };

  await router.generateJson("the prompt", schema, options);

  const call = state.calls.at(-1);
  assert.equal(call.prompt, "the prompt");
  assert.equal(call.schema, schema);
  assert.equal(call.options, options);
});

test("the chosen adapter's failure is not retried on the other provider", async () => {
  const router = makeProviderRouter({
    settingsRepo: { find: async () => ({ defaults: { planner_provider: "grok" } }) },
    grok: {
      generateJson: async () => {
        throw new Error("GROK_NOT_CONFIGURED");
      },
    },
    gemini: {
      generateJson: async () => {
        throw new Error("gemini must never be reached here");
      },
    },
  });

  // Answering with a model the operator did not choose would be worse than failing.
  await assert.rejects(() => router.generateJson("p", { title: "T" }), /GROK_NOT_CONFIGURED/);
});
