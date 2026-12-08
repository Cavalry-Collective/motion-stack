import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearResourceCache } from "./resource-cache";
import { useResource } from "./use-resource";

describe("useResource", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("loads once and lands in ready with the data", async () => {
    const load = vi.fn().mockResolvedValue(["a", "b"]);
    const { result } = renderHook(() => useResource(load));

    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.data).toEqual(["a", "b"]);
    expect(result.current.error).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("draws a stored answer at once on a later visit, refreshes it, and forgets it when the session ends", async () => {
    // Made once: a new `load` each render would refetch on every render.
    const firstLoad = vi.fn().mockResolvedValue(["old"]);
    const first = renderHook(() => useResource(firstLoad, { cacheKey: "list:1" }));
    await waitFor(() => expect(first.result.current.data).toEqual(["old"]));
    first.unmount();

    let answer!: (value: string[]) => void;
    const later = renderHook(() =>
      useResource(vi.fn().mockReturnValue(new Promise<string[]>((resolve) => (answer = resolve))), { cacheKey: "list:1" }),
    );
    expect(later.result.current.status).toBe("ready");
    expect(later.result.current.data).toEqual(["old"]);
    expect(later.result.current.isRefreshing).toBe(true);
    expect(later.result.current.isStale).toBe(true);
    await act(async () => answer(["new"]));
    expect(later.result.current.data).toEqual(["new"]);
    expect(later.result.current.isStale).toBe(false);
    later.unmount();

    clearResourceCache();
    const afterSignOut = renderHook(() => useResource(vi.fn().mockReturnValue(new Promise(() => {})), { cacheKey: "list:1" }));
    expect(afterSignOut.result.current.status).toBe("loading");
    expect(localStorage.length).toBe(0);
  });

  it("surfaces a failure as the error state", async () => {
    const boom = new Error("nope");
    const load = vi.fn().mockRejectedValue(boom);
    const { result } = renderHook(() => useResource(load));

    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.error).toBe(boom);
  });

  it("reload refetches, and keeps the previous data until the answer lands while saying it is refreshing", async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce("first")
      .mockResolvedValueOnce("second");
    const { result } = renderHook(() => useResource<string>(load));

    await waitFor(() => expect(result.current.data).toBe("first"));
    expect(result.current.isRefreshing).toBe(false);

    act(() => result.current.reload());
    expect(result.current.data).toBe("first");
    expect(result.current.status).toBe("ready");
    expect(result.current.isRefreshing).toBe(true);
    await waitFor(() => expect(result.current.data).toBe("second"));
    expect(result.current.isRefreshing).toBe(false);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("keeps polling while pollWhile says the data is still in flight", async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce({ running: true })
      .mockResolvedValueOnce({ running: false });
    const pollWhile = (data: { running: boolean }) => data.running;
    const { result } = renderHook(() =>
      useResource<{ running: boolean }>(load, { pollMs: 1_000, pollWhile }),
    );

    await waitFor(() => expect(result.current.data).toEqual({ running: true }));

    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await waitFor(() => expect(result.current.data).toEqual({ running: false }));

    // Terminal data — no further poll is scheduled.
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("pollOnError keeps the poll alive through a failed fetch", async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce("first")
      .mockRejectedValueOnce(new Error("blip"))
      .mockResolvedValueOnce("recovered");
    const { result } = renderHook(() =>
      useResource<string>(load, { pollMs: 1_000, pollOnError: true }),
    );

    await waitFor(() => expect(result.current.data).toBe("first"));
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await waitFor(() => expect(result.current.status).toBe("error"));

    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await waitFor(() => expect(result.current.data).toBe("recovered"));
    expect(result.current.status).toBe("ready");
  });

  it("a transient poll failure keeps the previously-rendered data", async () => {
    const load = vi
      .fn()
      .mockResolvedValueOnce({ running: true })
      .mockRejectedValueOnce(new Error("blip"));
    const { result } = renderHook(() =>
      useResource<{ running: boolean }>(load, { pollMs: 1_000, pollWhile: () => true }),
    );

    await waitFor(() => expect(result.current.data).toEqual({ running: true }));

    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.data).toEqual({ running: true });
  });

  describe("returning to a hidden tab", () => {
    const setVisibilityState = (state: "visible" | "hidden") =>
      Object.defineProperty(document, "visibilityState", { configurable: true, value: state });

    /** Flushing timers inside act settles the refetch this triggers. */
    const becomeVisible = () =>
      act(async () => {
        setVisibilityState("visible");
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(0);
      });

    afterEach(() => setVisibilityState("visible"));

    it("re-asks on the way back rather than waiting out the poll", async () => {
      // Browsers throttle a hidden tab's timers to a minute or more, which is how the
      // topbar's jobs light kept showing a count from before the tab was backgrounded.
      const load = vi.fn().mockResolvedValueOnce("stale").mockResolvedValueOnce("fresh");
      const { result } = renderHook(() => useResource<string>(load, { pollMs: 60_000 }));

      await waitFor(() => expect(result.current.data).toBe("stale"));

      setVisibilityState("hidden");
      await becomeVisible();

      expect(result.current.data).toBe("fresh");
      expect(load).toHaveBeenCalledTimes(2);
    });

    it("leaves a one-shot fetch alone — its screen owns the reload", async () => {
      const load = vi.fn().mockResolvedValue("once");
      renderHook(() => useResource<string>(load));

      await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
      await becomeVisible();

      expect(load).toHaveBeenCalledTimes(1);
    });
  });
});
