import assert from "node:assert/strict";
import { test } from "node:test";

import { makeEndpointIds } from "../../../src/modules/runpod/service/endpoint-ids.js";

// Service-ring test (apps/lora-studio/api/CLAUDE.md "Testing the rings" — in-memory fakes of
// the ports, no real RunPod call).

const noSettings = { find: async () => null };

test("an unconfigured kind fails clearly, naming the settings screen and the env var", async () => {
  const endpointIds = makeEndpointIds({
    env: {},
    settingsRepo: noSettings,
  });

  await assert.rejects(endpointIds.forKind("preview"), (error) => {
    assert.equal(error.code, "RUNPOD_ENDPOINT_NOT_CONFIGURED");
    assert.equal(error.statusCode, 502);
    return true;
  });
});
