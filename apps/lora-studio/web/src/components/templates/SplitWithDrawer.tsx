import { useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * The grid-plus-side-panel scaffold (design/app.css `.split--drawer`) — a
 * page-level layout, so it lives with the templates. Below the desktop breakpoint
 * the split collapses to one column and the panel reads as a section under the
 * grid rather than a drawer that eats the viewport.
 */
export function SplitWithDrawer({
  drawer,
  overlay = false,
  children,
  className,
}: {
  /** Null closes the drawer — the grid then spans the full width. */
  drawer: ReactNode;
  /**
   * Float the drawer over the right of the page instead of giving it a column, so
   * opening it does not reflow the grid under the pointer. For galleries, where a
   * narrower grid moves every tile.
   */
  overlay?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const splitRef = useRef<HTMLDivElement>(null);
  const floatRef = useRef<HTMLDivElement>(null);
  const floating = Boolean(drawer) && overlay;

  // A floating drawer starts level with the top of the split, not under the topbar, so
  // the page header and its primary action above the split stay in view and usable. As
  // the page scrolls it follows the split up until it meets the topbar, where it stops.
  // The offset is a measured position, so it is read from the layout, not from a token.
  useLayoutEffect(() => {
    if (!floating) return;
    const place = () => {
      const split = splitRef.current?.getBoundingClientRect();
      floatRef.current?.style.setProperty(
        "--drawer-top",
        `max(${split?.top ?? 0}px, calc(var(--header-clearance) + var(--spacing-3)))`,
      );
      // Its right edge lines up with the content's, not the window's gutter.
      if (split) {
        floatRef.current?.style.setProperty("--drawer-right", `${document.documentElement.clientWidth - split.right}px`);
      }
    };
    place();
    // Scroll events do not bubble; capturing on the window hears the page's own scroller.
    window.addEventListener("scroll", place, { capture: true, passive: true });
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, { capture: true });
      window.removeEventListener("resize", place);
    };
  }, [floating]);

  return (
    <div
      ref={splitRef}
      className={cn(
        // Below `lg` this is always a single `minmax(0,1fr)` track regardless of
        // `drawer` — plain `grid` with no explicit columns defaults the implicit
        // track to `auto`, which sizes to its content's min-content rather than the
        // container (the same gotcha Tile.tsx documents), so a drawer that's always
        // open (Deliver's persistent summary panel) pushed the page 74px past a
        // 320px viewport until this was pinned explicitly.
        "grid grid-cols-1 items-start gap-4",
        drawer && !overlay && "lg:grid-cols-[minmax(0,1fr)_var(--drawer-width)]",
        className,
      )}
    >
      <div className="min-w-0">{children}</div>
      {floating ? (
        // The floating drawer slides in from the right edge as it opens. Switching to
        // another item keeps this wrapper, so only an open plays the slide.
        <div
          ref={floatRef}
          className={cn(
            "lg:fixed lg:top-[var(--drawer-top,calc(var(--header-clearance)+var(--spacing-3)))] lg:right-[var(--drawer-right,var(--gutter-screen))] lg:z-overlay lg:w-(--drawer-width)",
            "lg:animate-panel-in motion-reduce:animate-none",
          )}
        >
          {drawer}
        </div>
      ) : (
        drawer
      )}
    </div>
  );
}
