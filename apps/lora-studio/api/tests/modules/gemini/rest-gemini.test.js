import assert from "node:assert/strict";
import { test } from "node:test";

import { makeRestGemini } from "../../../src/modules/gemini/repo/rest-gemini.js";
import { AppError } from "../../../src/shared/utils/errors.js";

// Repo-ring unit test against a fake fetch — never a live Gemini call
// (apps/lora-studio/api/CLAUDE.md "Testing the rings": "repo — integration tests"; here that
// integration boundary is the injectable fetchImpl, per stacks/vercel-csr/backend.md
// "P2 — real integrations behind the seam").

const noTokenSettingsRepo = { find: async () => ({ tokensEncrypted: {}, defaults: {} }) };
const tokenCipher = { decrypt: (blob) => blob.plain };

function fakeFetch({ status = 200, text } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: status < 400,
      status,
      json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }),
    };
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test("without a Gemini key configured anywhere, the call fails clearly before any fetch", async () => {
  const gemini = makeRestGemini({
    env: {},
    settingsRepo: noTokenSettingsRepo,
    tokenCipher,
    fetchImpl: () => {
      throw new Error("should not be called");
    },
  });

  await assert.rejects(
    () => gemini.generateJson("prompt", { title: "X" }),
    (error) => error instanceof AppError && error.code === "GEMINI_NOT_CONFIGURED" && error.statusCode === 502,
  );
});

test("the env key is used as a fallback and the JSON text is parsed", async () => {
  const fetchImpl = fakeFetch({ text: JSON.stringify({ slots: [] }) });
  const gemini = makeRestGemini({
    env: { GEMINI_API_KEY: "env-key" },
    settingsRepo: noTokenSettingsRepo,
    tokenCipher,
    fetchImpl,
  });

  const result = await gemini.generateJson("prompt", { title: "PlannerSlots" });

  assert.deepEqual(result, { slots: [] });
  assert.equal(fetchImpl.calls.length, 1);
  // The key travels in a header, never the URL, where proxies and logs would keep it.
  assert.equal(fetchImpl.calls[0].init.headers["x-goog-api-key"], "env-key");
  assert.doesNotMatch(fetchImpl.calls[0].url, /key=/);
  const body = JSON.parse(fetchImpl.calls[0].init.body);
  assert.equal(body.contents[0].parts[0].text, "prompt");
  assert.equal(body.generationConfig.responseSchema.title, undefined, "the fixture-only title is stripped");
  assert.equal(body.generationConfig.maxOutputTokens, 16_384);
  assert.ok(fetchImpl.calls[0].init.signal instanceof globalThis.AbortSignal);
});

test("image parts are labeled and encoded for multimodal planner calls", async () => {
  const fetchImpl = fakeFetch({ text: JSON.stringify({ slots: [] }) });
  const gemini = makeRestGemini({
    env: { GEMINI_API_KEY: "env-key" },
    settingsRepo: noTokenSettingsRepo,
    tokenCipher,
    fetchImpl,
  });

  await gemini.generateJson("prompt", { title: "PlannerSlots" }, {
    images: [{ key: "R2", buffer: Buffer.from("image-bytes"), contentType: "image/png" }],
  });

  const body = JSON.parse(fetchImpl.calls[0].init.body);
  assert.deepEqual(body.contents[0].parts.slice(1), [
    { text: "REFERENCE R2" },
    { inline_data: { mime_type: "image/png", data: Buffer.from("image-bytes").toString("base64") } },
  ]);
});

test("a settings-stored token takes priority over the env fallback", async () => {
  const fetchImpl = fakeFetch({ text: "{}" });
  const gemini = makeRestGemini({
    env: { GEMINI_API_KEY: "env-key" },
    settingsRepo: { find: async () => ({ tokensEncrypted: { gemini: { plain: "settings-key" } }, defaults: {} }) },
    tokenCipher,
    fetchImpl,
  });

  await gemini.generateJson("prompt", { title: "X" });
  // The key travels in a header, never the URL, where proxies and logs would keep it.
  assert.equal(fetchImpl.calls[0].init.headers["x-goog-api-key"], "settings-key");
  assert.doesNotMatch(fetchImpl.calls[0].url, /key=/);
});

test("a non-OK response is a 502 naming the upstream status", async () => {
  const gemini = makeRestGemini({
    env: { GEMINI_API_KEY: "k" },
    settingsRepo: noTokenSettingsRepo,
    tokenCipher,
    fetchImpl: fakeFetch({ status: 500 }),
  });

  await assert.rejects(
    () => gemini.generateJson("prompt", { title: "X" }),
    (error) => error instanceof AppError && error.code === "GEMINI_REQUEST_FAILED" && error.statusCode === 502,
  );
});

test("a response with no text content is a clear 502, not an empty success", async () => {
  const gemini = makeRestGemini({
    env: { GEMINI_API_KEY: "k" },
    settingsRepo: noTokenSettingsRepo,
    tokenCipher,
    fetchImpl: fakeFetch({ text: undefined }),
  });

  await assert.rejects(
    () => gemini.generateJson("prompt", { title: "X" }),
    (error) => error instanceof AppError && error.code === "GEMINI_EMPTY_RESPONSE",
  );
});

test("text that isn't valid JSON is a clear 502, not a crash", async () => {
  const gemini = makeRestGemini({
    env: { GEMINI_API_KEY: "k" },
    settingsRepo: noTokenSettingsRepo,
    tokenCipher,
    fetchImpl: fakeFetch({ text: "not json" }),
  });

  await assert.rejects(
    () => gemini.generateJson("prompt", { title: "X" }),
    (error) => error instanceof AppError && error.code === "GEMINI_INVALID_JSON",
  );
});

test("JSON that misses a required schema field is rejected at the provider boundary", async () => {
  const gemini = makeRestGemini({
    env: { GEMINI_API_KEY: "k" },
    settingsRepo: noTokenSettingsRepo,
    tokenCipher,
    fetchImpl: fakeFetch({ text: "{}" }),
  });

  await assert.rejects(
    () => gemini.generateJson("prompt", {
      title: "RequiredValue",
      type: "object",
      properties: { value: { type: "string" } },
      required: ["value"],
    }),
    (error) => error instanceof AppError && error.code === "GEMINI_INVALID_OUTPUT",
  );
});

test("oversized model input fails before fetch", async () => {
  let fetched = false;
  const gemini = makeRestGemini({
    env: { GEMINI_API_KEY: "k", LLM_MAX_INPUT_TOKENS: 1 },
    settingsRepo: noTokenSettingsRepo,
    tokenCipher,
    fetchImpl: async () => {
      fetched = true;
    },
  });

  await assert.rejects(
    () => gemini.generateJson("this prompt is too large", { title: "X" }),
    (error) => error instanceof AppError && error.code === "LLM_INPUT_TOO_LARGE",
  );
  assert.equal(fetched, false);
});

test("a provider timeout is classified and not retried", async () => {
  let calls = 0;
  const gemini = makeRestGemini({
    env: { GEMINI_API_KEY: "k" },
    settingsRepo: noTokenSettingsRepo,
    tokenCipher,
    fetchImpl: async () => {
      calls += 1;
      const error = new Error("timed out");
      error.name = "TimeoutError";
      throw error;
    },
  });

  await assert.rejects(
    () => gemini.generateJson("prompt", { title: "X" }),
    (error) => error instanceof AppError && error.code === "GEMINI_TIMEOUT",
  );
  assert.equal(calls, 1);
});

test("the fast tier overrides the operator's planner model, which exists for the planner", async () => {
  const fetchImpl = fakeFetch({ text: '{"ok":true}' });
  const gemini = makeRestGemini({
    env: { GEMINI_API_KEY: "k" },
    settingsRepo: { find: async () => ({ tokensEncrypted: {}, defaults: { planner_model: "gemini-pro-latest" } }) },
    tokenCipher,
    fetchImpl,
  });

  await gemini.generateJson("prompt", { title: "X" }, { tier: "fast" });
  assert.match(fetchImpl.calls[0].url, /models\/gemini-flash-latest:/);

  await gemini.generateJson("prompt", { title: "X" });
  assert.match(fetchImpl.calls[1].url, /models\/gemini-pro-latest:/);
});
