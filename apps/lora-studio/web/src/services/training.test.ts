import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./api-error";
import {
  createCheckpoint,
  createTarget,
  deleteCheckpoint,
  deleteTarget,
  listCheckpoints,
  listRuns,
  listTargets,
  requeueRun,
  startTraining,
  terminateRun,
  updateTarget,
} from "./training";

const TARGET_ROW = {
  id: "target-1",
  workflowId: "wf-1",
  family: "sdxl",
  checkpointId: "sdxl-1.0",
  checkpointDisplay: "SDXL 1.0 base",
  params: {
    epochs: 10,
    repeats: 8,
    lr: 1e-4,
    network_dim: 32,
    alpha: 16,
    resolution: 1024,
    batch_size: 2,
    scheduler: "cosine",
    optimizer: "adamw8bit",
    precision: "bf16",
    save_every: 2,
  },
  outputName: "mei_character_v1_sdxl",
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
};

const RUN_ROW = {
  id: "run-1",
  targetId: "target-1",
  runNumber: 1,
  status: "running",
  progress: { epoch: 3, total: 10, loss: 0.09, pct: 30, phase: "train" },
  files: null,
  error: null,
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

describe("listCheckpoints", () => {
  it("parses the catalog and its per-family defaults", async () => {
    respondWith({
      data: [
        { id: "sdxl-1.0", pageUrl: "https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0", display: "SDXL 1.0 base", family: "sdxl", base: true, note: null },
      ],
      defaults: { sdxl: TARGET_ROW.params, flux: { ...TARGET_ROW.params, network_dim: 16 } },
    });

    const catalog = await listCheckpoints();
    expect(catalog.data[0].id).toBe("sdxl-1.0");
    expect(catalog.defaults.sdxl?.epochs).toBe(10);
  });

  it("serves the cached catalogue until Settings changes a checkpoint, then fetches it again", async () => {
    const catalogue = { data: [], defaults: {} };
    const created = {
      id: "example-civitai-checkpoint",
      display: "Example checkpoint",
      family: "sdxl",
      hfRepo: null,
      downloadUrl: "https://civitai.com/api/download/models/100001",
      pageUrl: null,
      note: null,
      base: false,
      createdAt: "2026-12-06T00:00:00.000Z",
      updatedAt: "2026-12-06T00:00:00.000Z",
    };
    const fetchMock = vi.fn(async (url: string) =>
      new Response(JSON.stringify(url === "/api/checkpoints" ? catalogue : created), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const catalogueReads = () => fetchMock.mock.calls.filter(([url]) => url === "/api/checkpoints").length;

    await listCheckpoints();
    const before = catalogueReads();
    await listCheckpoints();
    expect(catalogueReads()).toBe(before);

    await createCheckpoint({
      id: created.id,
      display: created.display,
      family: "sdxl",
      hf_repo: null,
      download_url: created.downloadUrl,
      page_url: null,
      note: null,
      is_base: false,
    });
    const [url, options] = fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit];
    expect(url).toBe("/api/settings/checkpoints");
    expect(options.method).toBe("POST");

    await listCheckpoints();
    expect(catalogueReads()).toBe(before + 1);

    await deleteCheckpoint(created.id);
    await listCheckpoints();
    expect(catalogueReads()).toBe(before + 2);
  });
});

describe("listTargets", () => {
  it("GETs the workflow's targets and unwraps the envelope", async () => {
    const fetchMock = respondWith({ data: [TARGET_ROW] });

    const targets = await listTargets("wf-1");

    expect(callOf(fetchMock)[0]).toBe("/api/workflows/wf-1/targets");
    expect(targets[0].checkpointId).toBe("sdxl-1.0");
  });
});

describe("createTarget", () => {
  it("POSTs the checkpoint id and parses the created target", async () => {
    const fetchMock = respondWith(TARGET_ROW, { status: 201 });

    await createTarget("wf-1", { checkpoint_id: "sdxl-1.0" });

    const [url, options] = callOf(fetchMock);
    expect(url).toBe("/api/workflows/wf-1/targets");
    expect(options.method).toBe("POST");
    expect(JSON.parse(options.body as string)).toEqual({ checkpoint_id: "sdxl-1.0" });
  });

  it("maps a duplicate-checkpoint conflict onto a typed error", async () => {
    respondWith(
      { error: { code: "TARGET_ALREADY_EXISTS", message: "SDXL 1.0 base is already a target on this workflow." } },
      { status: 409 },
    );

    const failure = await createTarget("wf-1", { checkpoint_id: "sdxl-1.0" }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe("TARGET_ALREADY_EXISTS");
  });
});

describe("updateTarget", () => {
  it("PATCHes only the given params", async () => {
    const fetchMock = respondWith({ ...TARGET_ROW, params: { ...TARGET_ROW.params, epochs: 12 } });

    await updateTarget("target-1", { params: { epochs: 12 } });

    const [url, options] = callOf(fetchMock);
    expect(url).toBe("/api/targets/target-1");
    expect(options.method).toBe("PATCH");
    expect(JSON.parse(options.body as string)).toEqual({ params: { epochs: 12 } });
  });
});

describe("deleteTarget", () => {
  it("DELETEs /targets/:id", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(deleteTarget("target-1")).resolves.toBeUndefined();
    const [url, options] = callOf(fetchMock as unknown as ReturnType<typeof respondWith>);
    expect(url).toBe("/api/targets/target-1");
    expect(options.method).toBe("DELETE");
  });

  it("maps the has-runs conflict onto a typed error", async () => {
    respondWith(
      { error: { code: "TARGET_HAS_RUNS", message: "This target has training runs." } },
      { status: 409 },
    );

    const failure = await deleteTarget("target-1").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe("TARGET_HAS_RUNS");
  });
});

describe("startTraining", () => {
  it("POSTs an empty body by default and parses the dataset summary", async () => {
    const fetchMock = respondWith(
      { dataset: { pathname: "workflows/wf-1/dataset/dataset.zip", bytes: 41_000_000, count: 30 }, runs: [RUN_ROW] },
      { status: 201 },
    );

    const result = await startTraining("wf-1");

    const [url, options] = callOf(fetchMock);
    expect(url).toBe("/api/workflows/wf-1/train");
    expect(JSON.parse(options.body as string)).toEqual({});
    expect(result.dataset.count).toBe(30);
  });

  it("surfaces the too-small-dataset failure with the backend's own message", async () => {
    respondWith(
      { error: { code: "DATASET_TOO_SMALL", message: "Training needs at least 10 generated images — this dataset has 4." } },
      { status: 400 },
    );

    const failure = await startTraining("wf-1").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).message).toContain("at least 10 generated images");
  });
});

describe("listRuns", () => {
  it("filters by target and unwraps the envelope", async () => {
    const fetchMock = respondWith({ data: [RUN_ROW], page: 1, recordsPerPage: 200, totalRecords: 1 });

    const runs = await listRuns("wf-1", { targetId: "target-1" });

    expect(callOf(fetchMock)[0]).toBe("/api/workflows/wf-1/runs?recordsPerPage=200&target_id=target-1");
    expect(runs[0].status).toBe("running");
  });
});

describe("terminateRun / requeueRun", () => {
  it("POSTs to the run's terminate action", async () => {
    const fetchMock = respondWith({ ...RUN_ROW, status: "terminated" });

    const run = await terminateRun("run-1");

    expect(callOf(fetchMock)[0]).toBe("/api/runs/run-1/terminate");
    expect(run.status).toBe("terminated");
  });

  it("POSTs to the run's requeue action and gets back a fresh run row", async () => {
    const fetchMock = respondWith({ ...RUN_ROW, id: "run-2", runNumber: 2, status: "queued" }, { status: 201 });

    const run = await requeueRun("run-1");

    expect(callOf(fetchMock)[0]).toBe("/api/runs/run-1/requeue");
    expect(run.runNumber).toBe(2);
  });
});
