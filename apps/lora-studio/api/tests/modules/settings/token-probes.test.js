import assert from "node:assert/strict";
import { test } from "node:test";

import { makeRestTokenTests } from "../../../src/modules/settings/repo/rest-token-tests.js";

// Adapter-ring tests: the real rest adapter against an injected fetch, so the four provider
// probes are pinned to the URLs and headers they actually send without a live account
// (apps/lora-studio/api/CLAUDE.md "Testing the rings"). The routes are checked once, in
// tests/flows/settings-endpoints.flow.test.js.

/** A rest-adapter under test with one recorded call and a canned status. */
function restTests({ status = 200, tokens = {}, defaults = {} } = {}) {
  const calls = [];
  const port = makeRestTokenTests({
    env: {},
    // The cipher is the identity here: what it stores is what the probe should send.
    settingsRepo: { find: async () => ({ tokensEncrypted: tokens, defaults }) },
    tokenCipher: { decrypt: (blob) => blob.value },
    runpodEndpoints: { forKind: async () => "ep-train-test" },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return { status };
    },
  });
  return { port, calls };
}

const stored = (value) => ({ value });

test("each provider probe hits its documented endpoint with its documented auth", async () => {
  const runpod = restTests({ tokens: { runpod: stored("rp-key") } });
  assert.equal((await runpod.port.test("runpod")).ok, true);
  assert.equal(runpod.calls[0].url, "https://api.runpod.ai/v2/ep-train-test/health");
  assert.equal(runpod.calls[0].options.headers.authorization, "Bearer rp-key");

  const gemini = restTests({ tokens: { gemini: stored("gm-key") } });
  assert.equal((await gemini.port.test("gemini")).ok, true);
  assert.equal(gemini.calls[0].url, "https://generativelanguage.googleapis.com/v1beta/models");
  assert.equal(gemini.calls[0].options.headers["x-goog-api-key"], "gm-key");

  // Civitai's documented whoami — the one clean credential check either destination offers.
  const civitai = restTests({ tokens: { civitai: stored("cv-key") } });
  assert.equal((await civitai.port.test("civitai")).ok, true);
  assert.equal(civitai.calls[0].url, "https://civitai.com/api/v1/me");
  assert.equal(civitai.calls[0].options.headers.authorization, "Bearer cv-key");

  // TAMS documents no whoami, so the probe is an authenticated model read.
  const tensorart = restTests({
    tokens: { tensorart: stored("ta-key") },
    defaults: { tensorart_probe_model: "12345" },
  });
  assert.equal((await tensorart.port.test("tensorart")).ok, true);
  assert.equal(tensorart.calls[0].url, "https://ap-east-1.tensorart.cloud/v1/models/12345");
  assert.equal(tensorart.calls[0].options.headers.authorization, "Bearer ta-key");
});

test("a rejected token, an odd status, and an unreachable host are all readable results", async () => {
  const rejected = restTests({ status: 401, tokens: { civitai: stored("bad") } });
  assert.deepEqual(await rejected.port.test("civitai"), {
    ok: false,
    reason: "rejected",
    detail: "Civitai rejected the token (HTTP 401).",
  });
  const forbidden = restTests({ status: 403, tokens: { civitai: stored("bad") } });
  assert.equal((await forbidden.port.test("civitai")).reason, "rejected");

  // Only a refusal is a verdict on the key: the client must not tell the user to replace a
  // key the provider never judged.
  const rateLimited = restTests({ status: 429, tokens: { civitai: stored("ok") } });
  assert.equal((await rateLimited.port.test("civitai")).detail, "Civitai answered HTTP 429.");
  assert.equal((await rateLimited.port.test("civitai")).reason, "unexpected");

  const missingProbe = restTests({ status: 404, tokens: { tensorart: stored("ok") } });
  assert.match((await missingProbe.port.test("tensorart")).detail, /404 — check the id this test probes/);
  assert.equal((await missingProbe.port.test("tensorart")).reason, "unexpected");

  const noToken = restTests({});
  assert.equal((await noToken.port.test("runpod")).reason, "missing");

  const unreachable = makeRestTokenTests({
    env: {},
    settingsRepo: { find: async () => ({ tokensEncrypted: { gemini: stored("k") }, defaults: {} }) },
    tokenCipher: { decrypt: (blob) => blob.value },
    runpodEndpoints: { forKind: async () => "ep" },
    fetchImpl: async () => {
      throw new Error("ENOTFOUND");
    },
  });
  const result = await unreachable.test("gemini");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "unreachable");
  assert.match(result.detail, /could not be reached: ENOTFOUND/);
});

test("the env token is the bootstrap fallback when settings holds none", async () => {
  const port = makeRestTokenTests({
    env: { CIVITAI_TOKEN: "from-env" },
    settingsRepo: { find: async () => ({ tokensEncrypted: {}, defaults: {} }) },
    tokenCipher: { decrypt: () => "unused" },
    runpodEndpoints: { forKind: async () => "ep" },
    fetchImpl: async (url, options) => {
      assert.equal(options.headers.authorization, "Bearer from-env");
      return { status: 200 };
    },
  });
  assert.equal((await port.test("civitai")).ok, true);
});
