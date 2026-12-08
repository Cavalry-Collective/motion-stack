import assert from "node:assert/strict";
import { test } from "node:test";

import { makeRestGrok } from "../../../src/modules/gemini/repo/rest-grok.js";

// Repo-ring unit test against a fake fetch — never a live xAI call.

const tokenCipher = { decrypt: (blob) => blob.plain };

function fakeFetch() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), init });
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '{"ok":true}' } }] }),
    };
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

const grokWith = (defaults, fetchImpl) =>
  makeRestGrok({
    env: { XAI_API_KEY: "k" },
    settingsRepo: { find: async () => ({ tokensEncrypted: {}, defaults }) },
    tokenCipher,
    fetchImpl,
  });

test("the fast tier asks for the non-reasoning model, whatever the planner is set to", async () => {
  const fetchImpl = fakeFetch();
  const grok = grokWith({ planner_model: "grok-4.5" }, fetchImpl);

  await grok.generateJson("prompt", { title: "X" }, { tier: "fast" });
  assert.equal(fetchImpl.calls[0].body.model, "grok-4.20-0309-non-reasoning");
  assert.equal(fetchImpl.calls[0].body.max_tokens, 16_384);
  assert.ok(fetchImpl.calls[0].init.signal instanceof globalThis.AbortSignal);

  await grok.generateJson("prompt", { title: "X" });
  assert.equal(fetchImpl.calls[1].body.model, "grok-4.5");
});

test("a planner model left on a Gemini name is ignored rather than sent to xAI", async () => {
  // Switching provider without clearing the model is the case that produced it.
  const fetchImpl = fakeFetch();
  const grok = grokWith({ planner_model: "gemini-pro-latest" }, fetchImpl);

  await grok.generateJson("prompt", { title: "X" });
  assert.equal(fetchImpl.calls[0].body.model, "grok-4.5");
});
