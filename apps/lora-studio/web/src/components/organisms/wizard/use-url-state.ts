import { useCallback } from "react";

import { usePathname, useRouter, useSearchParams } from "@/lib/navigation";

/**
 * One query parameter as state. The grids' filter and open record are exactly the
 * state a link, a refresh and the back button must preserve, so they live in the URL
 * rather than in a component (apps/lora-studio/web/CLAUDE.md "URL routing" — "shareable
 * state lives in the URL").
 *
 * `replace` by default: opening a tile is a view change, and it should not take a
 * back-button press each to walk out of a grid the user clicked through. `push` is for
 * a view that covers the screen (a phone's modal sheet), where Back is how people
 * expect to close it.
 */
export function useUrlState(
  key: string,
): [string | null, (value: string | null, options?: { history?: "push" | "replace" }) => void] {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const setValue = useCallback(
    (next: string | null, { history = "replace" }: { history?: "push" | "replace" } = {}) => {
      const params = new URLSearchParams(searchParams.toString());
      if (next === null) params.delete(key);
      else params.set(key, next);

      const query = params.toString();
      router[history](query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [key, pathname, router, searchParams],
  );

  return [searchParams.get(key), setValue];
}
