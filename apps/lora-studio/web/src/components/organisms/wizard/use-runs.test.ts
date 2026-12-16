import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { listRuns } from "@/services/training";
import type { Run } from "@/services/training";

import { RUNS_POLL_INTERVAL_MS, useRuns } from "./use-runs";

vi.mock("@/services/training", () => ({ listRuns: vi.fn() }));

const listRunsMock = vi.mocked(listRuns);

function run(id: string, status: Run["status"]): Run {
  return {
    id,
    targetId: "target-1",
    runNumber: 1,
    status,
    progress: null,
    files: null,
    error: null,
    jobId: "job-1",
    trainedWith: null,
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

/** Flushes the fetch's promise chain without advancing real time (mirrors
 * ./use-dataset-items.test.ts). */
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function tick(times = 1) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RUNS_POLL_INTERVAL_MS * times);
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("useRuns", () => {
  it("stops after the first fetch when every run is terminal", async () => {
    listRunsMock.mockResolvedValue([run("run-1", "succeeded"), run("run-2", "failed")]);

    renderHook(() => useRuns("wf-1"));
    await settle();

    await tick(3);
    expect(listRunsMock).toHaveBeenCalledTimes(1);
  });

  it("draws the runs stored from the last visit at once, and polls on the refreshed list, never the stored one", async () => {
    listRunsMock.mockResolvedValueOnce([run("run-1", "running")]).mockResolvedValue([run("run-1", "succeeded")]);
    const first = renderHook(() => useRuns("wf-1"));
    await settle();
    first.unmount();

    const later = renderHook(() => useRuns("wf-1"));
    expect(later.result.current.status).toBe("ready");
    expect(later.result.current.runs[0].status).toBe("running");
    await settle();
    expect(later.result.current.runs[0].status).toBe("succeeded");

    await tick(3);
    expect(listRunsMock).toHaveBeenCalledTimes(2);
  });

  it("keeps polling while a run is queued or running, and stops once all land", async () => {
    listRunsMock
      .mockResolvedValueOnce([run("run-1", "running")])
      .mockResolvedValueOnce([run("run-1", "running")])
      .mockResolvedValue([run("run-1", "succeeded")]);

    const { result } = renderHook(() => useRuns("wf-1"));
    await settle();

    await tick();
    expect(listRunsMock).toHaveBeenCalledTimes(2);

    await tick();
    expect(listRunsMock).toHaveBeenCalledTimes(3);
    expect(result.current.runs[0].status).toBe("succeeded");

    await tick(3);
    expect(listRunsMock).toHaveBeenCalledTimes(3);
  });

  it("surfaces a failed load as the error state, and stops polling", async () => {
    listRunsMock.mockRejectedValue(new Error("nope"));

    const { result } = renderHook(() => useRuns("wf-1"));
    await settle();

    expect(result.current.status).toBe("error");
    await tick(2);
    expect(listRunsMock).toHaveBeenCalledTimes(1);
  });

  it("stops the loop when the component unmounts mid-flight", async () => {
    listRunsMock.mockResolvedValue([run("run-1", "queued")]);

    const { unmount } = renderHook(() => useRuns("wf-1"));
    await settle();
    unmount();

    await tick(3);
    expect(listRunsMock).toHaveBeenCalledTimes(1);
  });

  it("reload() re-fetches on demand", async () => {
    listRunsMock.mockResolvedValue([run("run-1", "succeeded")]);

    const { result } = renderHook(() => useRuns("wf-1"));
    await settle();
    expect(listRunsMock).toHaveBeenCalledTimes(1);

    act(() => result.current.reload());
    await settle();
    expect(listRunsMock).toHaveBeenCalledTimes(2);
  });
});
