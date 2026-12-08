import { useCallback, useSyncExternalStore } from "react";

/**
 * Whether a CSS media query matches, kept current as the window changes. For a layout
 * that differs in structure, not only in style (a side panel on a desktop, a modal sheet
 * on a phone), where a breakpoint class cannot do it alone.
 *
 * Without `matchMedia` (jsdom in tests) it reports `fallback`.
 */
export function useMediaQuery(query: string, fallback = true): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window.matchMedia !== "function") return () => {};
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () =>
    typeof window.matchMedia === "function" ? window.matchMedia(query).matches : fallback,
  );
}

/** Tailwind's `lg`, where the studio's side panels sit beside their grid. */
export const DESKTOP_QUERY = "(min-width: 64rem)";
