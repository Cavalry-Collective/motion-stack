import { useId } from "react";
import type { HTMLAttributes, ReactNode, Ref } from "react";

import { cn } from "@/lib/cn";

/**
 * The sticky side panel a grid opens next to itself (design/app.css `.panel`).
 * Compose it into a `SplitWithDrawer` (templates/) for the two-column layout;
 * below the desktop breakpoint it stops sticking and reads as a section.
 */
export function Panel({
  title,
  titleId,
  actions,
  media,
  children,
  className,
  ref,
  ...landmark
}: Omit<HTMLAttributes<HTMLElement>, "title"> & {
  title: ReactNode;
  /** Only needed when something outside the panel must reference the heading. */
  titleId?: string;
  actions?: ReactNode;
  /**
   * An image the panel leads with. When present the heading reads underneath it —
   * the picture is what identifies the item, and the title captions it.
   */
  media?: ReactNode;
  children: ReactNode;
  className?: string;
  /** For a caller that moves focus into the panel when it opens. */
  ref?: Ref<HTMLElement>;
}) {
  const generatedId = useId();
  const headingId = titleId ?? generatedId;

  const heading = (
    <h2 id={headingId} className="m-0 font-display text-300 leading-tight font-bold tracking-tight">
      {title}
    </h2>
  );

  return (
    <aside
      ref={ref}
      aria-labelledby={landmark["aria-label"] ? undefined : headingId}
      {...landmark}
      className={cn(
        "grid gap-3 rounded-3 border border-border bg-card p-(--box-padding-lg) shadow-2",
        // The aside is the grid item itself, so `sticky` has the whole grid row to travel
        // in. It sticks one gap below the top of the page's scroller, and the height left
        // for it is the window less the topbar and that gap above and below. A floating
        // drawer (SplitWithDrawer `overlay`) sets `--drawer-top` to where it starts.
        "lg:sticky lg:top-(--spacing-3) lg:overflow-y-auto",
        "lg:max-h-[calc(100dvh-var(--drawer-top,calc(var(--header-clearance)+var(--spacing-3)))-var(--spacing-3))]",
        className,
      )}
    >
      {media ? (
        <>
          {/* The actions sit on the media's top right corner, so the picture starts at the
              panel's padding and the close control is in the same place in every drawer.
              They come first in the DOM so focus reaches them before the media. */}
          <div className="relative">
            {actions ? (
              <div className="absolute top-(--spacing-2) right-(--spacing-2) z-1 flex gap-2 [&>*]:bg-card [&>*]:shadow-1">
                {actions}
              </div>
            ) : null}
            {media}
          </div>
          {heading}
        </>
      ) : (
        <div className="flex flex-wrap items-baseline gap-2">
          {heading}
          {/* `self-start`, not the row's baseline: a title long enough to wrap dragged the
              action down with it, leaving a close button sitting low against two lines of
              heading instead of at the panel's top right. */}
          {actions ? (
            <span className="ml-auto flex items-center gap-2 self-start">{actions}</span>
          ) : null}
        </div>
      )}
      {children}
    </aside>
  );
}
