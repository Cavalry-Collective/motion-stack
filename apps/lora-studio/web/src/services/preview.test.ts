import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./api-error";
import { createPreview, deletePreviewBatch, deletePreviewRender, listPreviews, suggestPrompt } from "./preview";

const BATCH_ROW = {
  id: "batch-1",
  workflowId: "wf-1",
  targetId: "target-1",
  request: { renders: [{ prompt: "me1char, portrait", lora_weight: 0.8 }], run_id: "run-1" },
  results: null,
  status: "queued",
  jobId: "job-1",
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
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

describe("createPreview", () => {
  it("POSTs the target id and renders, and parses the created batch", async () => {
    const fetchMock = respondWith(BATCH_ROW, { status: 201 });

    const batch = await createPreview("wf-1", {
      target_id: "target-1",
      renders: [{ prompt: "me1char, portrait", lora_weight: 0.8 }],
    });

    const [url, options] = callOf(fetchMock);
    expect(url).toBe("/api/workflows/wf-1/previews");
    expect(options.method).toBe("POST");
    expect(JSON.parse(options.body as string)).toEqual({
      target_id: "target-1",
      renders: [{ prompt: "me1char, portrait", lora_weight: 0.8 }],
    });
    expect(batch.status).toBe("queued");
  });

  it("maps the no-trained-LoRA conflict onto a typed error", async () => {
    respondWith(
      { error: { code: "NO_TRAINED_LORA", message: "SDXL 1.0 base has no successful training run yet." } },
      { status: 409 },
    );

    const failure = await createPreview("wf-1", { target_id: "target-1", renders: [{ prompt: "x" }] }).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe("NO_TRAINED_LORA");
  });
});

describe("deletePreviewBatch and deletePreviewRender", () => {
  it("DELETE the batch, or one render named by its pathname in the query", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const calls = fetchMock as unknown as ReturnType<typeof respondWith>;

    await expect(deletePreviewBatch("wf-1", "batch-1")).resolves.toBeUndefined();
    expect(callOf(calls, 0)[0]).toBe("/api/workflows/wf-1/previews/batch-1");
    expect(callOf(calls, 0)[1].method).toBe("DELETE");

    // A Blob locator is a whole URL, so it travels encoded in the query.
    await deletePreviewRender("wf-1", "batch-1", "https://blob.test/workflows/wf-1/preview/batch-1/r_01.png");
    expect(callOf(calls, 1)[0]).toBe(
      "/api/workflows/wf-1/previews/batch-1/renders?pathname=https%3A%2F%2Fblob.test%2Fworkflows%2Fwf-1%2Fpreview%2Fbatch-1%2Fr_01.png",
    );
    expect(callOf(calls, 1)[1].method).toBe("DELETE");
  });
});

describe("listPreviews", () => {
  it("rewrites a backend-scoped render URL onto the /api proxy", async () => {
    respondWith({
      data: [
        {
          ...BATCH_ROW,
          status: "succeeded",
          results: {
            renders: [{ pathname: "workflows/wf-1/preview/batch-1/r1.png", seed: 7, lora_weight: 0.8, url: "/internal/v1/files/wf-1/preview/batch-1/r1.png" }],
            timings: { load_s: 38.4 },
          },
        },
      ],
      page: 1,
      recordsPerPage: 200,
      totalRecords: 1,
    });

    const batches = await listPreviews("wf-1");
    expect(batches[0].results?.renders?.[0].url).toBe("/api/files/wf-1/preview/batch-1/r1.png");
  });

  it("passes the target filter through as a query param", async () => {
    const fetchMock = respondWith({ data: [], page: 1, recordsPerPage: 200, totalRecords: 0 });

    await listPreviews("wf-1", { targetId: "target-1" });

    expect(callOf(fetchMock)[0]).toBe("/api/workflows/wf-1/previews?recordsPerPage=200&target_id=target-1");
  });

  it("keeps a failed batch's error message intact", async () => {
    respondWith({
      data: [{ ...BATCH_ROW, status: "failed", results: { error: "The preview job returned no rendered images." } }],
      page: 1,
      recordsPerPage: 200,
      totalRecords: 1,
    });

    const batches = await listPreviews("wf-1");
    expect(batches[0].results?.error).toBe("The preview job returned no rendered images.");
  });
});

describe("suggestPrompt", () => {
  it("POSTs the idea and returns the prompt", async () => {
    const fetchMock = respondWith({ prompt: "ava_lora, 1person, night, neon" });
    expect(await suggestPrompt("wf-1", { idea: "Night" })).toBe("ava_lora, 1person, night, neon");
    const [url, options] = callOf(fetchMock);
    expect(url).toBe("/api/workflows/wf-1/prompt-suggestions");
    expect(options.method).toBe("POST");
    expect(JSON.parse(String(options.body))).toEqual({ idea: "Night" });
  });

  it("sends no idea when there is none", async () => {
    const fetchMock = respondWith({ prompt: "ava_lora standing by a window" });
    await suggestPrompt("wf-1");
    expect(JSON.parse(String(callOf(fetchMock)[1].body))).toEqual({});
  });

  it("maps a refusal onto a typed error", async () => {
    respondWith(
      { error: { code: "TRIGGER_WORD_REQUIRED", message: "Set this LoRA's trigger word first.", correlationId: "c-1" } },
      { status: 409 },
    );
    await expect(suggestPrompt("wf-1")).rejects.toBeInstanceOf(ApiError);
  });
});
