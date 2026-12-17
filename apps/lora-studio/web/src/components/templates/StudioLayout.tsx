import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * The studio's frame (design/studio-redesign.html `.studio`): a pinned stage rail beside
 * the content at `lg` and up; below that the rail becomes a strip above the content, so
 * nothing scrolls sideways on a phone. The content area owns the page gutter and width.
 */
export function StudioLayout({
  rail,
  children,
  className,
}: {
  rail: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    // Below `lg` the rows are explicit: two auto rows split the spare height of a short
    // page, which stretched the rail strip into an empty band above the stage.
    <div
      className={cn(
        "grid min-h-full grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr]",
        "lg:grid-cols-[var(--stage-rail-width)_minmax(0,1fr)] lg:grid-rows-none",
        className,
      )}
    >
      <div className="min-w-0 border-b border-border bg-card lg:sticky lg:top-[0px] lg:h-[calc(100dvh-var(--header-clearance))] lg:border-r lg:border-b-0">
        {rail}
      </div>
      <div className="min-w-0">
        {/* Below `lg` a stage's main action pins to the bottom of the screen
            (StageMainAction); the content keeps room for it so the last row clears it.
            The bar publishes its measured height, since a reason line or the Dataset
            selection actions make it taller than one button. The stage is the page's
            main content, and the skip link's target. */}
        <main
          id="main"
          className={cn(
            "mx-auto grid w-full max-w-content grid-cols-[minmax(0,1fr)] content-start gap-(--page-title-gap) px-(--gutter-screen) pt-5 pb-6 lg:px-5",
            "max-lg:has-[[data-stage-main-action]]:pb-[calc(var(--spacing-6)+var(--stage-action-clearance,calc(var(--control-height)+var(--spacing-3)*2+env(safe-area-inset-bottom,0px))))]",
          )}
        >
          {children}
        </main>
      </div>
    </div>
  );
}
