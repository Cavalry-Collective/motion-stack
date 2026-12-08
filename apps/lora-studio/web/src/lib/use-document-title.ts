import { useEffect } from "react";

/**
 * The one place a screen sets the browser tab's title. index.html carries the default
 * (the product name); a screen that wants its own says so here, and the title is put
 * back when it unmounts, so a stale title can't outlive the screen that set it.
 */
export function useDocumentTitle(title: string) {
  useEffect(() => {
    const previous = document.title;
    document.title = title;
    return () => {
      document.title = previous;
    };
  }, [title]);
}
