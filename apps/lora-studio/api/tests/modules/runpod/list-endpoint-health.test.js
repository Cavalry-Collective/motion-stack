import assert from "node:assert/strict";
import { test } from "node:test";

import { makeListEndpointHealth } from "../../../src/modules/runpod/service/list-endpoint-health.js";

const endpoints = (ids) => ({
  async forKind(kind) {
    if (!ids[kind]) throw new Error(`no endpoint for ${kind}`);
    return ids[kind];
  },
});

const ALL = { qwen_edit: "ep-edit", lora_train: "ep-train", preview: "ep-preview" };

/** Worker limits per endpoint; an endpoint left out has a limit RunPod would not say. */
const limits = (byEndpoint = {}) => ({
  async getWorkersMax(endpointId) {
    if (!(endpointId in byEndpoint)) throw new Error("RunPod is unreachable");
    return byEndpoint[endpointId];
  },
});

test("reports every configured kind with its worker and queue counts", async () => {
  const listEndpointHealth = makeListEndpointHealth({
    runpodEndpoints: endpoints(ALL),
    runpodPort: {
      async health() {
        return { jobs: { inQueue: 2, inProgress: 1 }, workers: { ready: 1, running: 1 } };
      },
    },
    runpodAdminPort: limits({ "ep-edit": 4, "ep-train": 0 }),
  });

  const rows = await listEndpointHealth();

  assert.deepEqual(
    rows.map((row) => row.kind),
    ["qwen_edit", "lora_train", "preview"],
  );
  assert.equal(rows[0].state, "working");
  assert.equal(rows[0].queue.inQueue, 2);
  // Zeros are spelled out, so a state with no workers reads as none rather than unknown.
  assert.equal(rows[0].workers.throttled, 0);
  assert.equal(rows[0].workersMax, 4);
  // A pool at limit 0 is named apart, whatever its worker counts say.
  assert.equal(rows[1].state, "disabled");
  assert.equal(rows[1].workersMax, 0);
  // A limit RunPod would not report leaves the state to the worker counts.
  assert.equal(rows[2].workersMax, null);
  assert.equal(rows[2].state, "working");
});

test("a kind with no endpoint configured says so instead of failing the whole list", async () => {
  const listEndpointHealth = makeListEndpointHealth({
    runpodEndpoints: endpoints({ qwen_edit: "ep-edit" }),
    runpodPort: {
      async health() {
        return { jobs: { inQueue: 0 }, workers: { idle: 1 } };
      },
    },
    runpodAdminPort: limits({ "ep-edit": 4 }),
  });

  const rows = await listEndpointHealth();

  assert.equal(rows.find((row) => row.kind === "qwen_edit").state, "warm");
  const missing = rows.find((row) => row.kind === "preview");
  assert.equal(missing.state, "not_configured");
  assert.equal(missing.endpointId, null);
  assert.equal(missing.workers, null);
});

test("an endpoint whose health call fails is unreadable, and the others still report", async () => {
  const listEndpointHealth = makeListEndpointHealth({
    runpodEndpoints: endpoints(ALL),
    runpodPort: {
      async health(endpointId) {
        if (endpointId === "ep-train") throw new Error("RunPod is unreachable");
        return { jobs: { inQueue: 0 }, workers: { idle: 2 } };
      },
    },
    runpodAdminPort: limits(),
  });

  const rows = await listEndpointHealth();

  assert.equal(rows.find((row) => row.kind === "lora_train").state, "unreadable");
  assert.equal(rows.find((row) => row.kind === "preview").state, "warm");
});
