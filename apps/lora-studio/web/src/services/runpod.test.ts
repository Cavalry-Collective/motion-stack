import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./api-error";
import { listWorkers, purgeQueue, setWorkersMax, terminateWorker } from "./runpod";

function respondWith(body: unknown, init: ResponseInit = {}) {
  const fetchMock = vi.fn(async () => new Response(body === null ? null : JSON.stringify(body), init));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const callOf = (fetchMock: ReturnType<typeof respondWith>) =>
  fetchMock.mock.calls[0] as unknown as [string, RequestInit];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const POOL = {
  kind: "lora_train",
  endpointId: "train-endpoint-1",
  workersMax: 2,
  queue: { inQueue: 1, inProgress: 1 },
  canTerminateWorker: false,
  workers: [
    {
      id: "f2m6h9l3kc5d",
      status: "running",
      gpu: "NVIDIA A100 80GB PCIe",
      dataCenter: "US-TX-3",
      uptimeSeconds: 1560,
      isStale: false,
      job: { id: "job-1", type: "train", workflowId: "wf-1", workflowName: "Juno" },
    },
  ],
};

describe("listWorkers", () => {
  it("GETs the pool and unwraps it", async () => {
    const fetchMock = respondWith({ data: POOL });

    const pool = await listWorkers("lora_train");

    expect(callOf(fetchMock)[0]).toBe("/api/runpod/lora_train/workers");
    expect(pool.workers[0].job?.workflowName).toBe("Juno");
  });

  it("refuses a worker state it does not know, rather than drawing it", async () => {
    respondWith({ data: { ...POOL, workers: [{ ...POOL.workers[0], status: "exploded" }] } });

    await expect(listWorkers("lora_train")).rejects.toThrow();
  });
});

describe("pool actions", () => {
  it("purges a queue and returns the count removed", async () => {
    const fetchMock = respondWith({ data: { removed: 3 } });

    expect(await purgeQueue("preview")).toEqual({ removed: 3 });
    expect(callOf(fetchMock)[0]).toBe("/api/runpod/preview/purge-queue");
    expect(callOf(fetchMock)[1].method).toBe("POST");
  });

  it("sets a pool's maximum with the backend's field name", async () => {
    const fetchMock = respondWith({ data: { workersMax: 4 } });

    expect(await setWorkersMax("qwen_edit", 4)).toEqual({ workersMax: 4 });
    const [url, options] = callOf(fetchMock);
    expect(url).toBe("/api/runpod/qwen_edit");
    expect(options.method).toBe("PATCH");
    expect(JSON.parse(options.body as string)).toEqual({ workers_max: 4 });
  });

  it("surfaces the 409 when RunPod cannot stop one worker", async () => {
    respondWith(
      { error: { code: "WORKER_TERMINATE_UNSUPPORTED", message: "Use Terminate all.", correlationId: "c-1" } },
      { status: 409 },
    );

    const failure = await terminateWorker("preview", "w-1").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe("WORKER_TERMINATE_UNSUPPORTED");
  });
});
