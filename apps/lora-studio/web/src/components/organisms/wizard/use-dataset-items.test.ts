import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { listItems } from "@/services/dataset";
import type { DatasetItem, DatasetItemList } from "@/services/dataset";
import { listJobs } from "@/services/jobs";

import { DATASET_POLL_INTERVAL_MS, useDatasetItems } from "./use-dataset-items";

vi.mock("@/services/dataset", () => ({ listItems: vi.fn() }));
vi.mock("@/services/jobs", () => ({ listJobs: vi.fn() }));

const listItemsMock = vi.mocked(listItems);
const listJobsMock = vi.mocked(listJobs);

const item = (id: string, status: DatasetItem["status"]): DatasetItem => ({
  id,
  workflowId: "wf-1",
  slotId: id,
  label: id,
  instruction: null,
  caption: null,
  tags: [],
  sourceReferenceId: null,
  status,
  error: null,
  currentVersionId: null,
  captionEdited: false,
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
  url: null,
  thumbnailUrl: null,
});

const page = (items: DatasetItem[]): DatasetItemList => ({
  data: items,
  page: 1,
  recordsPerPage: 200,
  totalRecords: items.length,
});

beforeEach(() => {
  vi.useFakeTimers();
  listJobsMock.mockResolvedValue([]);
});

/**
 * Testing Library's `waitFor` polls on real timers, which never advance here — so the
 * fetch's promise chain is flushed by advancing the fake clock by nothing at all.
 */
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function tick(times = 1) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(DATASET_POLL_INTERVAL_MS * times);
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("useDatasetItems", () => {
  it("stops after the first fetch when nothing is generating, and a later visit draws the stored items while it refreshes them", async () => {
    listItemsMock.mockResolvedValue(page([item("S01", "generated")]));

    const first = renderHook(() => useDatasetItems("wf-1"));
    await settle();

    await tick(3);
    expect(listItemsMock).toHaveBeenCalledTimes(1);
    first.unmount();

    listItemsMock.mockResolvedValue(page([item("S01", "generated"), item("S02", "generated")]));
    const later = renderHook(() => useDatasetItems("wf-1"));
    expect(later.result.current.status).toBe("ready");
    expect(later.result.current.items.map((each) => each.id)).toEqual(["S01"]);
    expect(later.result.current.isStale).toBe(true);
    await settle();
    expect(later.result.current.items.map((each) => each.id)).toEqual(["S01", "S02"]);
    expect(later.result.current.isStale).toBe(false);
  });

  it("keeps polling while an item is generating, and stops the tick after it lands", async () => {
    listItemsMock
      .mockResolvedValueOnce(page([item("S01", "generating")]))
      .mockResolvedValueOnce(page([item("S01", "generating")]))
      .mockResolvedValue(page([item("S01", "generated")]));

    const { result } = renderHook(() => useDatasetItems("wf-1"));
    await settle();

    await tick();
    expect(listItemsMock).toHaveBeenCalledTimes(2);

    await tick();
    expect(listItemsMock).toHaveBeenCalledTimes(3);
    expect(result.current.items[0].status).toBe("generated");

    // The third response had nothing running, so no fourth tick was booked.
    await tick(3);
    expect(listItemsMock).toHaveBeenCalledTimes(3);
  });

  it("keeps polling for work the items don't show, such as a caption job", async () => {
    listItemsMock.mockResolvedValue(page([item("S01", "generated")]));

    renderHook(() => useDatasetItems("wf-1", { pollWhile: true }));
    await settle();

    await tick(2);
    expect(listItemsMock).toHaveBeenCalledTimes(3);
  });

  it("surfaces a failed load as the error state, and stops polling", async () => {
    listItemsMock.mockRejectedValue(new Error("nope"));

    const { result } = renderHook(() => useDatasetItems("wf-1"));
    await settle();
    expect(result.current.status).toBe("error");

    await tick(2);
    expect(listItemsMock).toHaveBeenCalledTimes(1);
  });

  it("stops the loop when the component unmounts mid-flight", async () => {
    listItemsMock.mockResolvedValue(page([item("S01", "generating")]));

    const { unmount } = renderHook(() => useDatasetItems("wf-1"));
    await settle();
    unmount();

    await tick(3);
    expect(listItemsMock).toHaveBeenCalledTimes(1);
  });
});
