import { useEffect, useState } from "react";
import type { RefObject } from "react";

/**
 * For a row that scrolls sideways when it does not fit (tabs, the Settings section row
 * on a phone): whether more is hidden past the right edge, so the row can fade there.
 */
export function useMoreToTheRight(listRef: RefObject<HTMLElement | null>): boolean {
  const [moreToTheRight, setMoreToTheRight] = useState(false);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => setMoreToTheRight(list.scrollLeft + list.clientWidth < list.scrollWidth - 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    list.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      list.removeEventListener("scroll", measure);
    };
  }, [listRef]);

  return moreToTheRight;
}

/** The mask that fades a sideways row's right edge while more is hidden there. */
export const FADE_RIGHT_EDGE_CLASS =
  "[mask-image:linear-gradient(to_right,black_calc(100%-var(--spacing-5)),transparent)]";

/**
 * Scrolls `item` into view inside `list`, sideways only. `scrollIntoView` would also
 * scroll the page to it, which a row near the top of a screen must not do.
 */
export function revealSideways(list: HTMLElement, item: HTMLElement) {
  if (item.offsetLeft < list.scrollLeft) {
    list.scrollLeft = item.offsetLeft;
  } else if (item.offsetLeft + item.offsetWidth > list.scrollLeft + list.clientWidth) {
    list.scrollLeft = item.offsetLeft + item.offsetWidth - list.clientWidth;
  }
}
