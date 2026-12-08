import assert from "node:assert/strict";
import { test } from "node:test";

import { makeRestRunpod } from "../../../src/modules/runpod/repo/rest-runpod.js";
import { toJobStatus } from "../../../src/modules/runpod/domain/runpod-port.js";

// Repo-ring adapter test against a fake fetch — never a live endpoint
// (apps/lora-studio/api/CLAUDE.md "Testing the rings"). The shapes asserted here are the ones
// documented at https://docs.runpod.io/serverless/endpoints/operation-reference.

const ok = (body) => ({ ok: true, status: 200, json: async () => body });

function fakeFetch(responder) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return responder(url, options);
  };
  return { calls, fetchImpl };
}

const noSettings = { find: async () => null };
const cipher = { decrypt: (blob) => blob.value };

function buildAdapter({ responder, env = { RUNPOD_API_KEY: "env-key" }, settingsRepo = noSettings }) {
  const { calls, fetchImpl } = fakeFetch(responder);
  return { calls, runpod: makeRestRunpod({ env, settingsRepo, tokenCipher: cipher, fetchImpl }) };
}

test("submit POSTs /run with the input and webhook, and returns RunPod's request id", async () => {
  const { calls, runpod } = buildAdapter({
    responder: () => ok({ id: "req-1", status: "IN_QUEUE" }),
  });

  const submission = await runpod.submit("ep-9", { instruction: "add a hat" }, "https://studio.test/hook");

  assert.deepEqual(submission, { id: "req-1", status: "IN_QUEUE" });
  assert.equal(calls[0].url, "https://api.runpod.ai/v2/ep-9/run");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers.authorization, "Bearer env-key");
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    input: { instruction: "add a hat" },
    webhook: "https://studio.test/hook",
  });
});

test("submit omits the webhook key entirely when there is no callback URL", async () => {
  const { calls, runpod } = buildAdapter({ responder: () => ok({ id: "req-2" }) });

  await runpod.submit("ep-9", { a: 1 }, null);

  assert.deepEqual(JSON.parse(calls[0].options.body), { input: { a: 1 } });
});

test("submit includes the explicit workload execution policy", async () => {
  const { calls, runpod } = buildAdapter({ responder: () => ok({ id: "req-policy" }) });
  const policy = { executionTimeout: 900_000, ttl: 7_200_000 };

  await runpod.submit("ep-9", { a: 1 }, null, { policy });

  assert.deepEqual(JSON.parse(calls[0].options.body), { input: { a: 1 }, policy });
  assert.ok(calls[0].options.signal instanceof globalThis.AbortSignal);
});

test("status GETs /status/:id and cancel POSTs /cancel/:id", async () => {
  const { calls, runpod } = buildAdapter({
    responder: (url) =>
      url.includes("/status/")
        ? ok({ id: "req-3", status: "COMPLETED", output: { pathname: "p.png" } })
        : ok({ id: "req-3", status: "CANCELLED" }),
  });

  const status = await runpod.status("ep-9", "req-3");
  const cancelled = await runpod.cancel("ep-9", "req-3");

  assert.equal(calls[0].url, "https://api.runpod.ai/v2/ep-9/status/req-3");
  assert.equal(calls[0].options.method, "GET");
  assert.equal(status.output.pathname, "p.png");
  assert.equal(calls[1].url, "https://api.runpod.ai/v2/ep-9/cancel/req-3");
  assert.equal(calls[1].options.method, "POST");
  assert.equal(cancelled.status, "CANCELLED");
});

test("the Settings token wins over the bootstrap env key", async () => {
  const { calls, runpod } = buildAdapter({
    responder: () => ok({ id: "req-4" }),
    settingsRepo: { find: async () => ({ tokensEncrypted: { runpod: { value: "settings-key" } } }) },
  });

  await runpod.submit("ep-9", {}, null);

  assert.equal(calls[0].options.headers.authorization, "Bearer settings-key");
});

test("an unconfigured key fails before any request leaves the process", async () => {
  const { calls, runpod } = buildAdapter({ responder: () => ok({}), env: {} });

  await assert.rejects(runpod.submit("ep-9", {}, null), (error) => {
    assert.equal(error.code, "RUNPOD_NOT_CONFIGURED");
    assert.equal(error.statusCode, 502);
    return true;
  });
  assert.equal(calls.length, 0);
});

test("a rejected request is definite, while lost or unreadable submit responses remain unclear", async () => {
  const rejected = buildAdapter({ responder: () => ({ ok: false, status: 429 }) });
  await assert.rejects(rejected.runpod.submit("ep-9", {}, null), (error) => {
    assert.equal(error.code, "RUNPOD_REQUEST_FAILED");
    return true;
  });

  const offline = buildAdapter({
    responder: () => {
      throw new Error("ECONNRESET");
    },
  });
  await assert.rejects(offline.runpod.submit("ep-9", {}, null), (error) => {
    assert.equal(error.code, "RUNPOD_SUBMIT_OUTCOME_UNKNOWN");
    return true;
  });

  const garbage = buildAdapter({
    responder: () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error("not json");
      },
    }),
  });
  await assert.rejects(garbage.runpod.submit("ep-9", {}, null), (error) => {
    assert.equal(error.code, "RUNPOD_SUBMIT_OUTCOME_UNKNOWN");
    return true;
  });
});

test("a submission RunPod refuses with 409 has its own code and carries RunPod's reason", async () => {
  const refused = buildAdapter({
    responder: () => ({ ok: false, status: 409, text: async () => `{"error":"endpoint has max workers 0"}` }),
  });
  await assert.rejects(refused.runpod.submit("ep-9", {}, null), (error) => {
    assert.equal(error.code, "RUNPOD_SUBMIT_REFUSED");
    assert.match(error.message, /max workers 0/);
    return true;
  });
});

test("an accepted submission with no request id has an unclear outcome, not a silent success", async () => {
  const { runpod } = buildAdapter({ responder: () => ok({ status: "IN_QUEUE" }) });

  await assert.rejects(runpod.submit("ep-9", {}, null), (error) => {
    assert.equal(error.code, "RUNPOD_SUBMIT_OUTCOME_UNKNOWN");
    return true;
  });
});

test("a status transport timeout is classified separately from an unclear submit", async () => {
  const { runpod } = buildAdapter({
    responder: () => {
      const error = new Error("timed out");
      error.name = "TimeoutError";
      throw error;
    },
  });

  await assert.rejects(runpod.status("ep-9", "req-1"), (error) => {
    assert.equal(error.code, "RUNPOD_TIMEOUT");
    return true;
  });
});

test("health GETs /health and returns the queue/worker counts verbatim", async () => {
  const { calls, runpod } = buildAdapter({
    responder: () => ok({ jobs: { inQueue: 3 }, workers: { running: 1 } }),
  });

  const health = await runpod.health("ep-9");

  assert.equal(calls[0].url, "https://api.runpod.ai/v2/ep-9/health");
  assert.equal(calls[0].options.method, "GET");
  assert.deepEqual(health, { jobs: { inQueue: 3 }, workers: { running: 1 } });
});

test("a 404 status is a distinct RUNPOD_REQUEST_NOT_FOUND, not the generic request-failed error", async () => {
  const { runpod } = buildAdapter({ responder: () => ({ ok: false, status: 404 }) });

  await assert.rejects(runpod.status("ep-9", "gone"), (error) => {
    assert.equal(error.code, "RUNPOD_REQUEST_NOT_FOUND");
    assert.equal(error.statusCode, 404);
    return true;
  });
});

test("every RunPod status maps onto one of our own, and an unknown one maps to null", () => {
  assert.equal(toJobStatus("IN_QUEUE"), "queued");
  assert.equal(toJobStatus("IN_PROGRESS"), "running");
  assert.equal(toJobStatus("COMPLETED"), "succeeded");
  assert.equal(toJobStatus("FAILED"), "failed");
  assert.equal(toJobStatus("TIMED_OUT"), "failed");
  assert.equal(toJobStatus("CANCELLED"), "terminated");
  assert.equal(toJobStatus("SOMETHING_NEW"), null);
});
