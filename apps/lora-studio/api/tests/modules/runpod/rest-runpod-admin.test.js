import assert from "node:assert/strict";
import { test } from "node:test";

import { makeRestRunpodAdmin } from "../../../src/modules/runpod/repo/rest-runpod-admin.js";

// Repo-ring adapter test against a fake fetch — never a live endpoint
// (apps/lora-studio/api/CLAUDE.md "Testing the rings").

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
  return { calls, admin: makeRestRunpodAdmin({ env, settingsRepo, tokenCipher: cipher, fetchImpl }) };
}

test("getWorkersMax GETs the serverless endpoint and returns its worker maximum", async () => {
  const { calls, admin } = buildAdapter({
    responder: () => ok({ id: "ep-9", workers: { max: 3, min: 0 } }),
  });

  const workersMax = await admin.getWorkersMax("ep-9");

  assert.equal(workersMax, 3);
  assert.equal(calls[0].url, "https://api.runpod.io/v2/serverless/ep-9");
  assert.equal(calls[0].options.method, "GET");
  assert.equal(calls[0].options.headers.authorization, "Bearer env-key");
});

test("an endpoint response with no worker maximum is a failure, not a silent 0", async () => {
  const { admin } = buildAdapter({ responder: () => ok({ id: "ep-9", workers: {} }) });

  await assert.rejects(admin.getWorkersMax("ep-9"), (error) => {
    assert.equal(error.code, "RUNPOD_INVALID_RESPONSE");
    return true;
  });
});

test("setWorkersMax PATCHes the serverless endpoint, then reads the stored value back", async () => {
  const { calls, admin } = buildAdapter({ responder: () => ok({ id: "ep-9", workers: { max: 0 } }) });

  await admin.setWorkersMax("ep-9", 0);

  assert.equal(calls[0].url, "https://api.runpod.io/v2/serverless/ep-9");
  assert.equal(calls[0].options.method, "PATCH");
  assert.deepEqual(JSON.parse(calls[0].options.body), { workers: { max: 0 } });
  assert.equal(calls[1].options.method, "GET");
});

test("a limit RunPod did not store is a failed change that names the value it kept", async () => {
  const { admin } = buildAdapter({ responder: () => ok({ id: "ep-9", workers: { max: 2 } }) });

  await assert.rejects(admin.setWorkersMax("ep-9", 4), (error) => {
    assert.equal(error.code, "RUNPOD_LIMIT_NOT_STORED");
    assert.match(error.message, /kept 2/);
    return true;
  });
});

test("the Settings token wins over the bootstrap env key, same as the job-submission adapter", async () => {
  const { calls, admin } = buildAdapter({
    responder: () => ok({ id: "ep-9", workers: { max: 2 } }),
    settingsRepo: { find: async () => ({ tokensEncrypted: { runpod: { value: "settings-key" } } }) },
  });

  await admin.getWorkersMax("ep-9");

  assert.equal(calls[0].options.headers.authorization, "Bearer settings-key");
});

test("an unconfigured key fails before any request leaves the process", async () => {
  const { calls, admin } = buildAdapter({ responder: () => ok({}), env: {} });

  await assert.rejects(admin.getWorkersMax("ep-9"), (error) => {
    assert.equal(error.code, "RUNPOD_NOT_CONFIGURED");
    return true;
  });
  assert.equal(calls.length, 0);
});

test("an HTTP error and a transport failure are each surfaced distinctly", async () => {
  const rejected = buildAdapter({ responder: () => ({ ok: false, status: 500 }) });
  await assert.rejects(rejected.admin.getWorkersMax("ep-9"), (error) => {
    assert.equal(error.code, "RUNPOD_REQUEST_FAILED");
    return true;
  });

  const offline = buildAdapter({
    responder: () => {
      throw new Error("ECONNRESET");
    },
  });
  await assert.rejects(offline.admin.getWorkersMax("ep-9"), (error) => {
    assert.equal(error.code, "RUNPOD_UNREACHABLE");
    return true;
  });
});

test("listWorkers reads RunPod's worker list and maps it to the port's shape", async () => {
  const { calls, admin } = buildAdapter({
    responder: () =>
      ok({
        summary: { running: 1, idle: 1, total: 2 },
        workers: [
          {
            id: "zt2uwdg1wg8rka",
            status: "RUNNING",
            gpuTypeId: "NVIDIA RTX PRO 6000 Blackwell Server Edition",
            dataCenterId: "US-WA-1",
            startedAt: "2026-10-25T05:03:29.74Z",
            isStale: false,
          },
          { id: "537ww5wzhbq1ut", status: "SOMETHING_NEW", isStale: true },
        ],
      }),
  });

  const workers = await admin.listWorkers("ep-9");

  assert.equal(calls[0].url, "https://api.runpod.io/v2/serverless/ep-9/workers");
  assert.equal(calls[0].options.method, "GET");
  assert.deepEqual(workers, [
    {
      id: "zt2uwdg1wg8rka",
      status: "running",
      gpu: "NVIDIA RTX PRO 6000 Blackwell Server Edition",
      dataCenter: "US-WA-1",
      startedAt: "2026-10-25T05:03:29.74Z",
      isStale: false,
    },
    { id: "537ww5wzhbq1ut", status: "unhealthy", gpu: null, dataCenter: null, startedAt: null, isStale: true },
  ]);
});

test("a worker list with no workers array is a failure, not an empty pool", async () => {
  const { admin } = buildAdapter({ responder: () => ok({ summary: {} }) });

  await assert.rejects(admin.listWorkers("ep-9"), (error) => {
    assert.equal(error.code, "RUNPOD_INVALID_RESPONSE");
    return true;
  });
});

test("purgeQueue posts to the Serverless purge operation and returns the count removed", async () => {
  const { calls, admin } = buildAdapter({ responder: () => ok({ removed: 3, status: "completed" }) });

  assert.deepEqual(await admin.purgeQueue("ep-9"), { removed: 3 });
  assert.equal(calls[0].url, "https://api.runpod.ai/v2/ep-9/purge-queue");
  assert.equal(calls[0].options.method, "POST");
});

test("a RunPod error on the worker list surfaces as a gateway failure", async () => {
  const { admin } = buildAdapter({ responder: () => ({ ok: false, status: 429, json: async () => ({}) }) });

  await assert.rejects(admin.listWorkers("ep-9"), (error) => {
    assert.equal(error.code, "RUNPOD_REQUEST_FAILED");
    return true;
  });
});

test("getBalance asks RunPod's GraphQL API for the account's credit and current spend", async () => {
  const { calls, admin } = buildAdapter({
    responder: () => ok({ data: { myself: { clientBalance: 12.345, currentSpendPerHr: 0.69 } } }),
  });

  assert.deepEqual(await admin.getBalance(), { balance: 12.345, spendPerHour: 0.69 });
  assert.equal(calls[0].url, "https://api.runpod.io/graphql");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers.authorization, "Bearer env-key");
  assert.match(JSON.parse(calls[0].options.body).query, /myself \{ clientBalance currentSpendPerHr \}/);
});

test("a balance answer with GraphQL errors or no balance is a failure, not a silent 0", async () => {
  for (const body of [{ errors: [{ message: "unauthorised" }] }, { data: { myself: {} } }]) {
    const { admin } = buildAdapter({ responder: () => ok(body) });
    await assert.rejects(admin.getBalance(), (error) => {
      assert.equal(error.code, "RUNPOD_INVALID_RESPONSE");
      return true;
    });
  }
});
