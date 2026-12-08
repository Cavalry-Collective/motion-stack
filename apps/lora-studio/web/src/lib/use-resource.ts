import { useCallback, useEffect, useRef, useState } from "react";

import { readCached, writeCached } from "@/lib/resource-cache";
import { useStaleHold } from "@/lib/stale-hold";

/**
 * The house shape for a screen's data: load on mount, expose
 * loading / error / ready, reload on demand, and optionally keep polling while the
 * data says work is still in flight. Extracted from the per-screen copies so the
 * abort/cancel/reschedule bookkeeping exists once.
 *
 * `load` must be referentially stable (wrap it in `useCallback`) — it is an effect
 * dependency, so a new identity re-fetches.
 *
 * Matching the original copies: `reload` re-fetches without flipping status back to
 * `loading`, so the screen keeps its content (or its error) until the new answer
 * lands; `data` survives a failed poll, so a transient error doesn't blank a
 * previously-rendered screen.
 */
export type ResourceState<T> = {
  status: "loading" | "error" | "ready";
  data: T | null;
  error: unknown;
  /**
   * A fetch is in flight, from its start until it settles. `status` stays `ready` while
   * new params load, so this is how a screen can show that what it holds is about to
   * change.
   */
  isRefreshing: boolean;
  /**
   * `data` is a stored answer (`cacheKey`) that no fetch has answered since it was drawn.
   * An automatic action must wait for this to clear. A screen's buttons are held for it
   * by the surrounding `StaleHoldArea` (lib/stale-hold.tsx).
   */
  isStale: boolean;
  reload: () => void;
};

export function useResource<T>(
  load: (signal: AbortSignal) => Promise<T>,
  options: {
    /** Re-fetch cadence; only used while `pollWhile` (or, absent that, always) says to. */
    pollMs?: number;
    /** Keep polling only while this returns true for the latest data. */
    pollWhile?: (data: T) => boolean;
    /**
     * Keep the poll alive through a failed fetch. Off by default — a screen's
     * error state owns the retry; an ambient indicator that must ride out a
     * transient blip (the jobs light) opts in.
     */
    pollOnError?: boolean;
    /**
     * Draw the last answer stored under this key at once, then refresh it. The key must
     * name everything the load depends on (its params), and the data must survive JSON.
     */
    cacheKey?: string;
  } = {},
): ResourceState<T> {
  const cacheKey = options.cacheKey;
  const [status, setStatus] = useState<ResourceState<T>["status"]>(() =>
    cacheKey !== undefined && readCached<T>(cacheKey) !== undefined ? "ready" : "loading",
  );
  const [data, setData] = useState<T | null>(() => (cacheKey === undefined ? null : (readCached<T>(cacheKey) ?? null)));
  const [error, setError] = useState<unknown>(null);
  const [isRefreshing, setIsRefreshing] = useState(true);
  const [isStale, setIsStale] = useState(() => cacheKey !== undefined && readCached<T>(cacheKey) !== undefined);
  // New params with a stored answer draw it straight away instead of the old page's rows.
  // Adjusted during render (react.dev "adjusting state when a prop changes"), not in an effect.
  const [drawnKey, setDrawnKey] = useState(cacheKey);
  if (cacheKey !== drawnKey) {
    setDrawnKey(cacheKey);
    const cached = cacheKey === undefined ? undefined : readCached<T>(cacheKey);
    if (cached !== undefined) {
      setData(cached);
      setStatus("ready");
    }
    setIsStale(cached !== undefined);
  }
  useStaleHold(isStale);
  const [reloadToken, setReloadToken] = useState(0);

  // A ref, not effect deps: an inline `pollWhile` closure would otherwise re-run
  // the fetch effect (and refetch) on every render. Synced in its own effect —
  // declared first, so it lands before the fetch effect on any shared render —
  // and polling always reads the latest options.
  const pollRef = useRef(options);
  useEffect(() => {
    pollRef.current = options;
  });

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    let running = false;

    async function fetchOnce() {
      running = true;
      setIsRefreshing(true);
      try {
        const next = await load(controller.signal);
        if (cancelled) return;

        setIsRefreshing(false);
        setIsStale(false);
        if (cacheKey !== undefined) writeCached(cacheKey, next);
        setData(next);
        setError(null);
        setStatus("ready");

        const { pollMs, pollWhile } = pollRef.current;
        if (pollMs && (pollWhile ? pollWhile(next) : true)) {
          timer = setTimeout(() => void fetchOnce(), pollMs);
        }
      } catch (cause) {
        if (cancelled || (cause instanceof DOMException && cause.name === "AbortError")) return;
        setIsRefreshing(false);
        // The error state replaces the stored answer on screen, and its retry must work.
        setIsStale(false);
        setError(cause);
        setStatus("error");

        const { pollMs, pollOnError } = pollRef.current;
        if (pollMs && pollOnError) {
          timer = setTimeout(() => void fetchOnce(), pollMs);
        }
      } finally {
        running = false;
      }
    }

    /**
     * A hidden tab has its timers throttled to a minute or more, so the poll alone can
     * leave an answer from before the tab was backgrounded on screen well after it is
     * looked at again. Coming back is the moment the data is read, so it is the moment
     * to re-ask. Polling resources only: a one-shot fetch is owned by its screen.
     */
    function refreshWhenVisible() {
      if (cancelled || running) return;
      if (!pollRef.current.pollMs) return;
      if (document.visibilityState !== "visible") return;
      clearTimeout(timer);
      void fetchOnce();
    }

    void fetchOnce();
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [load, reloadToken, cacheKey]);

  const reload = useCallback(() => setReloadToken((token) => token + 1), []);

  return { status, data, error, isRefreshing, isStale, reload };
}
