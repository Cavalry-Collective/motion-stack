import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./api-error";
import { clearPublish, draftListing, getDeliverables, publishWorkflow, recordPublish } from "./publishing";

const LISTING = {
  name: "Mei — photoreal character LoRA",
  description: "A photoreal character LoRA.",
  tags: ["character", "photoreal"],
  recommended: { weight_range: "0.7-0.9", steps: 30, cfg: 6, sampler: "dpmpp_2m_karras" },
  example_prompts: ["me1char, portrait"],
  trigger_word: "me1char",
};

function respondWith(body: unknown, init: ResponseInit = {}) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), init));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const callOf = (fetchMock: ReturnType<typeof respondWith>, index = 0) =>
  fetchMock.mock.calls[index] as unknown as [string, RequestInit];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("draftListing", () => {
  it("POSTs with no body and parses Gemini's draft", async () => {
    const fetchMock = respondWith(LISTING);

    const listing = await draftListing("wf-1");

    const [url, options] = callOf(fetchMock);
    expect(url).toBe("/api/workflows/wf-1/listing");
    expect(options.method).toBe("POST");
    expect(listing.name).toBe(LISTING.name);
  });
});

describe("getDeliverables", () => {
  it("rewrites every file/sample URL onto the /api proxy", async () => {
    respondWith({
      workflowId: "wf-1",
      triggerWord: "me1char",
      targets: [
        {
          targetId: "target-1",
          family: "sdxl",
          checkpointId: "sdxl-1.0",
          checkpointDisplay: "SDXL 1.0 base",
          outputName: "mei_character_v1_sdxl",
          params: { network_dim: 32, alpha: 16 },
          runId: "run-1",
          runNumber: 1,
          final: { pathname: "workflows/wf-1/runs/run-1/mei.safetensors", epoch: 10, final: true, url: "/internal/v1/files/wf-1/runs/run-1/mei.safetensors" },
          intermediates: [],
          samples: [{ pathname: "workflows/wf-1/runs/run-1/samples/1.jpg", url: "/internal/v1/files/wf-1/runs/run-1/samples/1.jpg" }],
          metrics: { final_loss: 0.081 },
          promptSnippet: "<lora:mei_character_v1_sdxl:0.8> me1char",
        },
      ],
      gpuSpend: { usd: 0.42, seconds: 2000, measuredRuns: 1, unmeasuredRuns: 0 },
      publishes: [],
    });

    const deliverables = await getDeliverables("wf-1");

    expect(deliverables.targets[0].final?.url).toBe("/api/files/wf-1/runs/run-1/mei.safetensors");
    expect(deliverables.targets[0].samples[0].url).toBe("/api/files/wf-1/runs/run-1/samples/1.jpg");
  });
});

describe("publishWorkflow", () => {
  it("POSTs destinations, listing and nsfw, and parses every per-destination result", async () => {
    const fetchMock = respondWith(
      {
        data: [
          {
            id: "pub-1",
            workflowId: "wf-1",
            destination: "civitai",
            listing: LISTING,
            status: "failed",
            remoteUrl: null,
            error:
              "PUBLISH_UNSUPPORTED: Civitai's public API is read-only. Upload manually at https://civitai.com/models/create (API reference: https://developer.civitai.com/site/reference/).",
            createdAt: "2026-07-01T00:00:00.000Z",
            updatedAt: "2026-07-01T00:00:00.000Z",
          },
        ],
      },
      { status: 201 },
    );

    const results = await publishWorkflow("wf-1", { destinations: ["civitai"], listing: LISTING, nsfw: false });

    const [url, options] = callOf(fetchMock);
    expect(url).toBe("/api/workflows/wf-1/publish");
    expect(JSON.parse(options.body as string)).toEqual({
      destinations: ["civitai"],
      listing: LISTING,
      nsfw: false,
    });
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe("failed");
    expect(results[0].error).toContain("PUBLISH_UNSUPPORTED");
  });
});

const PUBLISH_ROW = {
  id: "pub-1",
  workflowId: "wf-1",
  destination: "civitai",
  listing: {},
  status: "succeeded",
  remoteUrl: "https://civitai.com/models/1000001",
  error: null,
  createdAt: "2026-10-25T00:00:00.000Z",
  updatedAt: "2026-10-25T00:00:00.000Z",
};

describe("recordPublish / clearPublish", () => {
  it("PUTs the pasted link with the listing, and DELETEs to clear it", async () => {
    const fetchMock = respondWith(PUBLISH_ROW);
    const recorded = await recordPublish("wf-1", "civitai", "https://civitai.com/models/1000001", LISTING);
    expect(recorded.status).toBe("succeeded");
    const [url, options] = callOf(fetchMock);
    expect(url).toBe("/api/workflows/wf-1/publishes/civitai");
    expect(options.method).toBe("PUT");
    expect(JSON.parse(String(options.body))).toEqual({ remote_url: "https://civitai.com/models/1000001", listing: LISTING });

    const clearMock = respondWith({ ...PUBLISH_ROW, status: "pending", remoteUrl: null });
    expect((await clearPublish("wf-1", "civitai")).remoteUrl).toBe(null);
    expect(callOf(clearMock)[1].method).toBe("DELETE");
  });

  it("surfaces a link from another site as a typed error with the reason", async () => {
    respondWith(
      { error: { code: "VALIDATION_FAILED", message: "That link is not on civitai.", correlationId: "c-1" } },
      { status: 400 },
    );
    const failure = await recordPublish("wf-1", "civitai", "https://tensor.art/models/1").catch((cause) => cause);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure.message).toBe("That link is not on civitai.");
  });
});
